#include <flutter/dart_project.h>
#include <flutter/flutter_view_controller.h>
#include <windows.h>

#include <cstdint>
#include <cwctype>
#include <string>
#include <vector>

#include "flutter_window.h"
#include "utils.h"

namespace {

std::wstring ExecutableDirectory() {
  wchar_t path[MAX_PATH] = {};
  const DWORD len = GetModuleFileNameW(nullptr, path, MAX_PATH);
  if (len == 0 || len >= MAX_PATH) return L"";
  std::wstring full(path, len);
  const size_t slash = full.find_last_of(L"\\/");
  return slash == std::wstring::npos ? L"" : full.substr(0, slash);
}

std::string ScopeHashHex() {
  std::wstring dir = ExecutableDirectory();
  for (auto& ch : dir) ch = static_cast<wchar_t>(towlower(ch));
  uint64_t hash = 14695981039346656037ull;
  for (const wchar_t ch : dir) {
    hash ^= static_cast<uint64_t>(ch);
    hash *= 1099511628211ull;
  }
  const char digits[] = "0123456789abcdef";
  std::string hex(16, '0');
  for (int i = 15; i >= 0; --i) {
    hex[i] = digits[hash & 0xF];
    hash >>= 4;
  }
  return hex;
}

}  // namespace

int APIENTRY wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE prev,
                      _In_ wchar_t *command_line, _In_ int show_command) {
  // Attach to console when present (e.g., 'flutter run') or create a
  // new console when running with a debugger.
  if (!::AttachConsole(ATTACH_PARENT_PROCESS) && ::IsDebuggerPresent()) {
    CreateAndAttachConsole();
  }

  // Initialize COM, so that it is available for use in the library and/or
  // plugins.
  ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  bool start_hidden = false;
  bool allow_multiple = false;
  int argc = 0;
  wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (argv != nullptr) {
    for (int i = 1; i < argc; ++i) {
      const std::wstring arg(argv[i]);
      if (arg == L"--tray" || arg == L"--minimized") start_hidden = true;
      if (arg == L"--allow-multiple") allow_multiple = true;
    }
    LocalFree(argv);
  }

  const std::string scope_hash = ScopeHashHex();
  const std::wstring hash_w(scope_hash.begin(), scope_hash.end());
  const std::wstring mutex_name = L"Local\\TelaCore.Desktop." + hash_w;
  const std::wstring focus_msg_name = L"TelaCore.Focus." + hash_w;
  const UINT focus_msg = RegisterWindowMessageW(focus_msg_name.c_str());

  HANDLE single_instance_mutex = nullptr;
  if (!allow_multiple) {
    single_instance_mutex = CreateMutexW(nullptr, TRUE, mutex_name.c_str());
    if (single_instance_mutex != nullptr &&
        GetLastError() == ERROR_ALREADY_EXISTS) {
      // Existing instance for the same install root brings its window forward.
      PostMessageW(HWND_BROADCAST, focus_msg, 0, 0);
      CloseHandle(single_instance_mutex);
      ::CoUninitialize();
      return EXIT_SUCCESS;
    }
  }

  flutter::DartProject project(L"data");

  std::vector<std::string> command_line_arguments =
      GetCommandLineArguments();

  project.set_dart_entrypoint_arguments(std::move(command_line_arguments));

  FlutterWindow window(project, start_hidden, focus_msg);
  Win32Window::Point origin(10, 10);
  // FlClash's default desktop window size; the UI proportions are matched to
  // that reference.
  Win32Window::Size size(1280, 880);
  if (!window.Create(L"Tela Core", origin, size)) {
    if (single_instance_mutex) CloseHandle(single_instance_mutex);
    ::CoUninitialize();
    return EXIT_FAILURE;
  }
  if (!start_hidden) window.CenterOnScreen();
  window.SetQuitOnClose(true);

  ::MSG msg;
  while (::GetMessage(&msg, nullptr, 0, 0)) {
    ::TranslateMessage(&msg);
    ::DispatchMessage(&msg);
  }

  if (single_instance_mutex) CloseHandle(single_instance_mutex);
  ::CoUninitialize();
  return EXIT_SUCCESS;
}
