#include "desktop_shell.h"

#include <flutter/standard_method_codec.h>
#include <shellapi.h>

#include <map>

#include "resource.h"

namespace {

constexpr UINT kTrayCallbackMessage = WM_APP + 0x5A;
constexpr UINT_PTR kQuitTimerId = 0x7101;
constexpr UINT kMenuOpen = 1001;
constexpr UINT kMenuAutoStart = 1002;
constexpr UINT kMenuQuit = 1003;

const wchar_t kRunKeyPath[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const wchar_t kRunValueName[] = L"TelaCore";

bool IsAutoStartEnabled() {
  HKEY key = nullptr;
  if (RegOpenKeyExW(HKEY_CURRENT_USER, kRunKeyPath, 0, KEY_READ, &key) !=
      ERROR_SUCCESS) {
    return false;
  }
  wchar_t buffer[2048] = {};
  DWORD size = sizeof(buffer);
  DWORD type = 0;
  const LONG rc =
      RegQueryValueExW(key, kRunValueName, nullptr, &type,
                       reinterpret_cast<LPBYTE>(buffer), &size);
  RegCloseKey(key);
  if (rc != ERROR_SUCCESS || (type != REG_SZ && type != REG_EXPAND_SZ)) {
    return false;
  }
  return buffer[0] != L'\0';
}

std::wstring QuoteExecutableForStartup() {
  wchar_t exe_path[MAX_PATH] = {};
  const DWORD len = GetModuleFileNameW(nullptr, exe_path, MAX_PATH);
  std::wstring value;
  if (len > 0 && len < MAX_PATH) value.assign(exe_path, len);
  // Prefer launching directly minimized to tray after Windows sign-in.
  return L"\"" + value + L"\" --tray";
}

bool SetAutoStartEnabled(bool enabled, std::wstring* error) {
  HKEY key = nullptr;
  const LONG open_rc = RegCreateKeyExW(
      HKEY_CURRENT_USER, kRunKeyPath, 0, nullptr, REG_OPTION_NON_VOLATILE,
      KEY_SET_VALUE, nullptr, &key, nullptr);
  if (open_rc != ERROR_SUCCESS || key == nullptr) {
    if (error) *error = L"RegCreateKeyExW failed: " + std::to_wstring(open_rc);
    return false;
  }
  LONG rc = ERROR_SUCCESS;
  if (enabled) {
    const std::wstring value = QuoteExecutableForStartup();
    rc = RegSetValueExW(
        key, kRunValueName, 0, REG_SZ,
        reinterpret_cast<const BYTE*>(value.c_str()),
        static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t)));
  } else {
    rc = RegDeleteValueW(key, kRunValueName);
    if (rc == ERROR_FILE_NOT_FOUND) rc = ERROR_SUCCESS;
  }
  RegCloseKey(key);
  if (rc != ERROR_SUCCESS && error) {
    *error = L"Run key update failed: " + std::to_wstring(rc);
  }
  return rc == ERROR_SUCCESS;
}

bool ReadBoolArg(const flutter::EncodableValue* value, bool fallback) {
  if (value == nullptr) return fallback;
  if (const auto* b = std::get_if<bool>(value)) return *b;
  return fallback;
}

}  // namespace

DesktopShell::DesktopShell(HWND owner, flutter::BinaryMessenger* messenger,
                           UINT focus_message)
    : owner_(owner),
      focus_message_(focus_message),
      taskbar_created_message_(
          RegisterWindowMessageW(L"TaskbarCreated")) {
  chinese_ui_ = PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_CHINESE;
  channel_ = std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
      messenger, "tela_core/desktop",
      &flutter::StandardMethodCodec::GetInstance());
  channel_->SetMethodCallHandler(
      [this](const flutter::MethodCall<flutter::EncodableValue>& call,
             std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
                 result) { OnMethodCall(call, std::move(result)); });
}

DesktopShell::~DesktopShell() {
  RemoveTrayIcon();
  channel_->SetMethodCallHandler(nullptr);
}

void DesktopShell::InitializeTray() {
  AddOrUpdateTrayIcon(NIM_ADD);
}

void DesktopShell::AddOrUpdateTrayIcon(DWORD action) {
  if (owner_ == nullptr) return;
  nid_.cbSize = sizeof(nid_);
  nid_.hWnd = owner_;
  nid_.uID = 1;
  nid_.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  nid_.uCallbackMessage = kTrayCallbackMessage;
  nid_.hIcon = static_cast<HICON>(
      LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(IDI_APP_ICON),
                 IMAGE_ICON, 0, 0, LR_DEFAULTSIZE));
  if (nid_.hIcon == nullptr) {
    nid_.hIcon = LoadIconW(nullptr, IDI_APPLICATION);
  }
  const wchar_t* tip = L"Tela Core";
  wcsncpy_s(nid_.szTip, tip, _TRUNCATE);
  const BOOL ok = Shell_NotifyIconW(action, &nid_);
  if (action == NIM_ADD) {
    tray_added_ = ok == TRUE;
  }
  if (nid_.hIcon != nullptr) {
    DestroyIcon(nid_.hIcon);
    nid_.hIcon = nullptr;
  }
}

void DesktopShell::RemoveTrayIcon() {
  if (!tray_added_) return;
  Shell_NotifyIconW(NIM_DELETE, &nid_);
  tray_added_ = false;
}

void DesktopShell::RestoreWindow() {
  if (owner_ == nullptr) return;
  ShowWindow(owner_, SW_RESTORE);
  SetForegroundWindow(owner_);
}

void DesktopShell::RequestQuit() {
  if (quit_requested_) return;
  quit_requested_ = true;
  // Safety net: never trap the user if Dart-side shutdown stalls.
  SetTimer(owner_, kQuitTimerId, 20000, nullptr);
  channel_->InvokeMethod(
      "quitRequested", std::make_unique<flutter::EncodableValue>(nullptr));
}

bool DesktopShell::ToggleAutoStartFromMenu() {
  std::wstring error;
  return SetAutoStartEnabled(!IsAutoStartEnabled(), &error);
}

void DesktopShell::ShowTrayMenu() {
  if (owner_ == nullptr) return;
  POINT cursor{};
  GetCursorPos(&cursor);
  HMENU menu = CreatePopupMenu();
  if (menu == nullptr) return;

  UINT open_flags = MF_STRING;
  AppendMenuW(menu, open_flags, kMenuOpen,
              chinese_ui_ ? L"打开 Tela Core" : L"Open Tela Core");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  const bool auto_start = IsAutoStartEnabled();
  AppendMenuW(menu, auto_start ? (MF_STRING | MF_CHECKED) : MF_STRING,
              kMenuAutoStart,
              chinese_ui_ ? L"开机自动启动" : L"Launch at Windows startup");
  AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
  AppendMenuW(menu, MF_STRING, kMenuQuit,
              chinese_ui_ ? L"退出 Tela Core（停止托管引擎）"
                          : L"Quit Tela Core (stop engine)");

  SetForegroundWindow(owner_);
  const int cmd = TrackPopupMenu(
      menu, TPM_LEFTALIGN | TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY,
      cursor.x, cursor.y, 0, owner_, nullptr);
  DestroyMenu(menu);

  switch (cmd) {
    case kMenuOpen:
      RestoreWindow();
      break;
    case kMenuAutoStart:
      if (ToggleAutoStartFromMenu()) {
        channel_->InvokeMethod(
            "autoStartChanged",
            std::make_unique<flutter::EncodableValue>(IsAutoStartEnabled()));
      }
      break;
    case kMenuQuit:
      RequestQuit();
      break;
    default:
      break;
  }
}

bool DesktopShell::HandleMessage(HWND hwnd, UINT message, WPARAM wparam,
                                 LPARAM lparam, LRESULT* result) {
  if (focus_message_ != 0 && message == focus_message_) {
    RestoreWindow();
    if (result) *result = 0;
    return true;
  }
  if (taskbar_created_message_ != 0 &&
      message == taskbar_created_message_) {
    tray_added_ = false;
    AddOrUpdateTrayIcon(NIM_ADD);
    if (result) *result = 0;
    return true;
  }
  switch (message) {
    case WM_QUERYENDSESSION:
      // Windows is shutting down/restarting: never trap the session in tray.
      quit_requested_ = true;
      return false;
    case WM_CLOSE:
      if (close_to_tray_ && !quit_requested_) {
        ShowWindow(hwnd, SW_HIDE);
        if (result) *result = 0;
        return true;
      }
      return false;
    case WM_TIMER:
      if (wparam == kQuitTimerId) {
        KillTimer(owner_, kQuitTimerId);
        quit_requested_ = true;
        close_to_tray_ = false;
        if (owner_ != nullptr) DestroyWindow(owner_);
        if (result) *result = 0;
        return true;
      }
      return false;
    case WM_DESTROY:
      KillTimer(owner_, kQuitTimerId);
      RemoveTrayIcon();
      return false;
    default:
      break;
  }
  if (message == kTrayCallbackMessage) {
    const UINT event = LOWORD(lparam);
    if (event == WM_LBUTTONDBLCLK) {
      RestoreWindow();
    } else if (event == WM_RBUTTONUP || event == WM_CONTEXTMENU) {
      ShowTrayMenu();
    }
    if (result) *result = 0;
    return true;
  }
  return false;
}

void DesktopShell::OnMethodCall(
    const flutter::MethodCall<flutter::EncodableValue>& call,
    std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result) {
  const std::string& method = call.method_name();
  if (method == "configure") {
    const auto* map = std::get_if<flutter::EncodableMap>(call.arguments());
    if (map != nullptr) {
      const auto it = map->find(flutter::EncodableValue("closeToTray"));
      if (it != map->end()) close_to_tray_ = ReadBoolArg(&it->second, true);
    }
    result->Success();
  } else if (method == "setCloseToTray") {
    close_to_tray_ = ReadBoolArg(call.arguments(), true);
    result->Success();
  } else if (method == "isAutoStartEnabled") {
    result->Success(flutter::EncodableValue(IsAutoStartEnabled()));
  } else if (method == "setAutoStart") {
    std::wstring error;
    const bool ok = SetAutoStartEnabled(ReadBoolArg(call.arguments(), false),
                                        &error);
    if (ok) {
      result->Success();
    } else {
      result->Error("auto_start_failed", "Failed to update HKCU Run registry key");
    }
  } else if (method == "confirmQuit") {
    quit_requested_ = true;
    close_to_tray_ = false;
    KillTimer(owner_, kQuitTimerId);
    if (owner_ != nullptr) DestroyWindow(owner_);
    result->Success();
  } else if (method == "showWindow") {
    RestoreWindow();
    result->Success();
  } else if (method == "openUrl") {
    if (const auto* url = std::get_if<std::string>(call.arguments())) {
      int converted = MultiByteToWideChar(CP_UTF8, 0, url->c_str(), -1,
                                          nullptr, 0);
      std::wstring wide(static_cast<size_t>(converted > 0 ? converted : 0), 0);
      if (converted > 0) {
        MultiByteToWideChar(CP_UTF8, 0, url->c_str(), -1, wide.data(),
                            converted);
      }
      const auto rc = reinterpret_cast<INT_PTR>(ShellExecuteW(
          owner_, L"open", wide.c_str(), nullptr, nullptr, SW_SHOWNORMAL));
      result->Success(flutter::EncodableValue(rc > 32));
    } else {
      result->Success(flutter::EncodableValue(false));
    }
  } else {
    result->NotImplemented();
  }
}
