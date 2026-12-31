#ifndef RUNNER_FLUTTER_WINDOW_H_
#define RUNNER_FLUTTER_WINDOW_H_

#include <flutter/dart_project.h>
#include <flutter/encodable_value.h>
#include <flutter/flutter_view_controller.h>
#include <flutter/method_channel.h>

#include <memory>

#include "desktop_shell.h"
#include "gpu_telemetry_channel.h"
#include "path_picker_channel.h"
#include "win32_window.h"

// A window that does nothing but host a Flutter view.
class FlutterWindow : public Win32Window {
 public:
  // Creates a new FlutterWindow hosting a Flutter view running |project|.
  explicit FlutterWindow(const flutter::DartProject& project,
                         bool start_hidden = false, UINT focus_message = 0);
  virtual ~FlutterWindow();

 protected:
  // Win32Window:
  bool OnCreate() override;
  void OnDestroy() override;
  LRESULT MessageHandler(HWND window, UINT const message, WPARAM const wparam,
                         LPARAM const lparam) noexcept override;

 private:
  // The project to run.
  flutter::DartProject project_;

  // The Flutter instance hosted by this window.
  std::unique_ptr<flutter::FlutterViewController> flutter_controller_;

  // Native file/folder picker method channel.
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
      path_picker_channel_;

  // Native window chrome channel.
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
      window_channel_;

  // Native GPU telemetry channel.
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
      gpu_channel_;

  // Native tray icon / close-to-tray / autostart shell.
  std::unique_ptr<DesktopShell> desktop_shell_;

  bool start_hidden_ = false;
  UINT focus_message_ = 0;
  bool last_maximized_ = false;
};

#endif  // RUNNER_FLUTTER_WINDOW_H_
