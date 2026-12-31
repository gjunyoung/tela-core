#ifndef RUNNER_DESKTOP_SHELL_H_
#define RUNNER_DESKTOP_SHELL_H_

#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>
#include <windows.h>

#include <memory>
#include <string>

// Win32 tray icon, close-to-tray behavior, HKCU startup registration and
// external browser links, exposed over the `tela_core/desktop` channel.
class DesktopShell {
 public:
  DesktopShell(HWND owner, flutter::BinaryMessenger* messenger,
               UINT focus_message);
  ~DesktopShell();

  void InitializeTray();
  bool HandleMessage(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam,
                     LRESULT* result);

  // Startup (hidden-to-tray) hint from command line, before first frame.
  void set_start_hidden(bool value) { start_hidden_ = value; }
  bool start_hidden() const { return start_hidden_; }

 private:
  void OnMethodCall(
      const flutter::MethodCall<flutter::EncodableValue>& call,
      std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result);
  void RestoreWindow();
  void ShowTrayMenu();
  void AddOrUpdateTrayIcon(DWORD action);
  void RemoveTrayIcon();
  void RequestQuit();
  bool ToggleAutoStartFromMenu();

  HWND owner_ = nullptr;
  UINT focus_message_ = 0;
  UINT taskbar_created_message_ = 0;
  bool close_to_tray_ = true;
  bool quit_requested_ = false;
  bool start_hidden_ = false;
  bool tray_added_ = false;
  bool chinese_ui_ = true;
  NOTIFYICONDATAW nid_{};
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
};

#endif  // RUNNER_DESKTOP_SHELL_H_
