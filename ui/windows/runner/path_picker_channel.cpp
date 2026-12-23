#include "path_picker_channel.h"

#include <windows.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wrl/client.h>

#include <cstdio>
#include <string>
#include <vector>

#include <flutter/method_call.h>
#include <flutter/method_result.h>
#include <flutter/standard_method_codec.h>

#include "utils.h"

namespace {

using Microsoft::WRL::ComPtr;

struct PickerOptions {
  bool directory = false;
  std::string title;
  std::string initial_directory;
  std::vector<std::string> extensions;
};

std::wstring WideFromUtf8(const std::string& value) {
  if (value.empty()) return std::wstring();
  const int length = MultiByteToWideChar(
      CP_UTF8, 0, value.data(), static_cast<int>(value.size()), nullptr, 0);
  if (length <= 0) return std::wstring();
  std::wstring result(static_cast<size_t>(length), L'\0');
  MultiByteToWideChar(
      CP_UTF8, 0, value.data(), static_cast<int>(value.size()), result.data(),
      length);
  return result;
}

std::string GetString(const flutter::EncodableMap& arguments,
                      const std::string& key) {
  const auto found = arguments.find(flutter::EncodableValue(key));
  if (found == arguments.end()) return std::string();
  if (const auto* value = std::get_if<std::string>(&found->second)) {
    return *value;
  }
  return std::string();
}

std::vector<std::string> GetStringList(const flutter::EncodableMap& arguments,
                                       const std::string& key) {
  std::vector<std::string> result;
  const auto found = arguments.find(flutter::EncodableValue(key));
  if (found == arguments.end()) return result;
  const auto* list = std::get_if<flutter::EncodableList>(&found->second);
  if (list == nullptr) return result;
  for (const auto& item : *list) {
    if (const auto* value = std::get_if<std::string>(&item)) {
      result.push_back(*value);
    }
  }
  return result;
}

std::string HResultText(const char* action, HRESULT result) {
  char buffer[96];
  std::snprintf(buffer, sizeof(buffer), "%s (0x%08X)", action,
                static_cast<unsigned int>(result));
  return std::string(buffer);
}

// Returns true when a path was selected. A canceled dialog returns false with
// an empty |error|.
bool ShowPicker(const PickerOptions& options, std::string* selected,
                std::string* error) {
  ComPtr<IFileOpenDialog> dialog;
  HRESULT result = CoCreateInstance(CLSID_FileOpenDialog, nullptr,
                                    CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog));
  if (FAILED(result)) {
    *error = HResultText("CoCreateInstance failed", result);
    return false;
  }

  FILEOPENDIALOGOPTIONS flags = 0;
  result = dialog->GetOptions(&flags);
  if (FAILED(result)) {
    *error = HResultText("GetOptions failed", result);
    return false;
  }
  flags |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
  flags |= options.directory ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST;
  result = dialog->SetOptions(flags);
  if (FAILED(result)) {
    *error = HResultText("SetOptions failed", result);
    return false;
  }

  if (!options.title.empty()) {
    dialog->SetTitle(WideFromUtf8(options.title).c_str());
    dialog->SetOkButtonLabel(L"\u9009\u62e9");
  }

  if (!options.initial_directory.empty()) {
    ComPtr<IShellItem> folder;
    const std::wstring initial = WideFromUtf8(options.initial_directory);
    if (SUCCEEDED(SHCreateItemFromParsingName(initial.c_str(), nullptr,
                                             IID_PPV_ARGS(&folder)))) {
      dialog->SetFolder(folder.Get());
    }
  }

  if (!options.directory && !options.extensions.empty()) {
    std::wstring pattern;
    for (const auto& extension : options.extensions) {
      if (!pattern.empty()) pattern += L";";
      pattern += L"*." + WideFromUtf8(extension);
    }
    if (!pattern.empty()) {
      COMDLG_FILTERSPEC filters[] = {
          {L"\u6587\u4ef6", pattern.c_str()},
          {L"\u6240\u6709\u6587\u4ef6", L"*.*"},
      };
      result = dialog->SetFileTypes(2, filters);
      if (SUCCEEDED(result)) {
        dialog->SetFileTypeIndex(1);
      }
    }
  }

  HWND owner = GetActiveWindow();
  if (owner == nullptr) owner = GetForegroundWindow();
  result = dialog->Show(owner);
  if (result == HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
    return false;
  }
  if (FAILED(result)) {
    *error = HResultText("Show failed", result);
    return false;
  }

  ComPtr<IShellItem> item;
  result = dialog->GetResult(&item);
  if (FAILED(result)) {
    *error = HResultText("GetResult failed", result);
    return false;
  }

  PWSTR selected_path = nullptr;
  result = item->GetDisplayName(SIGDN_FILESYSPATH, &selected_path);
  if (FAILED(result)) {
    *error = HResultText("GetDisplayName failed", result);
    return false;
  }
  *selected = Utf8FromUtf16(selected_path);
  CoTaskMemFree(selected_path);
  if (selected->empty()) {
    *error = "Selected path could not be converted to UTF-8";
    return false;
  }
  return true;
}

}  // namespace

std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
CreateTelaPathPickerChannel(flutter::BinaryMessenger* messenger) {
  auto channel =
      std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
          messenger, "tela_core/path_picker",
          &flutter::StandardMethodCodec::GetInstance());

  channel->SetMethodCallHandler(
      [](const flutter::MethodCall<flutter::EncodableValue>& call,
         std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
             result) {
        PickerOptions options;
        if (call.arguments() != nullptr) {
          if (const auto* arguments =
                  std::get_if<flutter::EncodableMap>(call.arguments())) {
            options.title = GetString(*arguments, "title");
            options.initial_directory =
                GetString(*arguments, "initialDirectory");
            options.extensions = GetStringList(*arguments, "extensions");
          }
        }

        if (call.method_name() == "pickDirectory") {
          options.directory = true;
        } else if (call.method_name() != "pickFile") {
          result->NotImplemented();
          return;
        }

        std::string selected;
        std::string error;
        const bool accepted = ShowPicker(options, &selected, &error);
        if (!error.empty()) {
          result->Error("path_picker_failed", error);
        } else if (!accepted) {
          result->Success();
        } else {
          result->Success(flutter::EncodableValue(selected));
        }
      });

  return channel;
}
