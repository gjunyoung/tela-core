#include "flutter_window.h"

#include <flutter/standard_method_codec.h>

#include <optional>

#include "flutter/generated_plugin_registrant.h"

namespace {

// The Windows embedder can restore the stock caption on the first window;
// remove it once more before the window is shown.
void RemoveNativeCaption(HWND window) {
  const LONG_PTR style = GetWindowLongPtr(window, GWL_STYLE);
  if ((style & WS_CAPTION) == 0) {
    return;
  }
  SetWindowLongPtr(window, GWL_STYLE, style & ~static_cast<LONG_PTR>(WS_CAPTION));
  SetWindowPos(window, nullptr, 0, 0, 0, 0,
               SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE |
                   SWP_FRAMECHANGED);
}

}  // namespace

FlutterWindow::FlutterWindow(const flutter::DartProject& project,
                             bool start_hidden, UINT focus_message)
    : project_(project),
      start_hidden_(start_hidden),
      focus_message_(focus_message) {}

FlutterWindow::~FlutterWindow() {}

bool FlutterWindow::OnCreate() {
  if (!Win32Window::OnCreate()) {
    return false;
  }

  RECT frame = GetClientArea();

  // The size here must match the window dimensions to avoid unnecessary surface
  // creation / destruction in the startup path.
  flutter_controller_ = std::make_unique<flutter::FlutterViewController>(
      frame.right - frame.left, frame.bottom - frame.top, project_);
  // Ensure that basic setup of the controller was successful.
  if (!flutter_controller_->engine() || !flutter_controller_->view()) {
    return false;
  }
  RegisterPlugins(flutter_controller_->engine());
  path_picker_channel_ =
      CreateTelaPathPickerChannel(flutter_controller_->engine()->messenger());
  gpu_channel_ =
      CreateTelaGpuTelemetryChannel(flutter_controller_->engine()->messenger());
  window_channel_ =
      std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
          flutter_controller_->engine()->messenger(), "tela_core/window",
          &flutter::StandardMethodCodec::GetInstance());
  window_channel_->SetMethodCallHandler(
      [this](const flutter::MethodCall<flutter::EncodableValue>& call,
             std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
                 result) {
        HWND window = GetHandle();
        if (window == nullptr) {
          result->Error("window_unavailable", "The window is not available");
          return;
        }
        const std::string& method = call.method_name();
        if (method == "minimize") {
          ShowWindow(window, SW_MINIMIZE);
          result->Success();
        } else if (method == "toggleMaximize") {
          ShowWindow(window, IsZoomed(window) ? SW_RESTORE : SW_MAXIMIZE);
          result->Success();
        } else if (method == "close") {
          PostMessage(window, WM_CLOSE, 0, 0);
          result->Success();
        } else if (method == "startDragging") {
          ReleaseCapture();
          SendMessage(window, WM_SYSCOMMAND, SC_MOVE | HTCAPTION, 0);
          result->Success();
        } else if (method == "startResizeTop") {
          ReleaseCapture();
          const WPARAM command = IsZoomed(window)
                                     ? static_cast<WPARAM>(SC_MOVE | HTCAPTION)
                                     : static_cast<WPARAM>(SC_SIZE | WMSZ_TOP);
          SendMessage(window, WM_SYSCOMMAND, command, 0);
          result->Success();
        } else if (method == "isMaximized") {
          result->Success(flutter::EncodableValue(IsZoomed(window) != FALSE));
        } else {
          result->NotImplemented();
        }
      });
  desktop_shell_ = std::make_unique<DesktopShell>(
      GetHandle(), flutter_controller_->engine()->messenger(), focus_message_);
  desktop_shell_->set_start_hidden(start_hidden_);
  desktop_shell_->InitializeTray();

  const HWND view = flutter_controller_->view()->GetNativeWindow();
  SetChildContent(view);

  flutter_controller_->engine()->SetNextFrameCallback([&]() {
    RemoveNativeCaption(GetHandle());
    if (!start_hidden_) this->Show();
  });

  // Flutter can complete the first frame before the "show window" callback is
  // registered. The following call ensures a frame is pending to ensure the
  // window is shown. It is a no-op if the first frame hasn't completed yet.
  flutter_controller_->ForceRedraw();

  return true;
}

void FlutterWindow::OnDestroy() {
  if (desktop_shell_) {
    desktop_shell_.reset();
  }
  if (gpu_channel_) {
    gpu_channel_->SetMethodCallHandler(nullptr);
    gpu_channel_ = nullptr;
  }
  if (window_channel_) {
    window_channel_->SetMethodCallHandler(nullptr);
    window_channel_ = nullptr;
  }
  if (path_picker_channel_) {
    path_picker_channel_->SetMethodCallHandler(nullptr);
    path_picker_channel_ = nullptr;
  }
  if (flutter_controller_) {
    flutter_controller_ = nullptr;
  }

  Win32Window::OnDestroy();
}

LRESULT
FlutterWindow::MessageHandler(HWND hwnd, UINT const message,
                              WPARAM const wparam,
                              LPARAM const lparam) noexcept {
  if (desktop_shell_) {
    LRESULT desktop_result = 0;
    if (desktop_shell_->HandleMessage(hwnd, message, wparam, lparam,
                                      &desktop_result)) {
      return desktop_result;
    }
  }
  if (message == WM_GETMINMAXINFO) {
    // Without the stock caption Windows otherwise maximizes to the whole
    // monitor, covering the taskbar. Keep the maximize box inside the work
    // area; the frame still adds its own invisible border.
    auto* info = reinterpret_cast<MINMAXINFO*>(lparam);
    const UINT dpi = GetDpiForWindow(hwnd);
    const UINT min_dpi = dpi == 0 ? 96u : dpi;
    info->ptMinTrackSize.x = MulDiv(1180, static_cast<int>(min_dpi), 96);
    info->ptMinTrackSize.y = MulDiv(820, static_cast<int>(min_dpi), 96);
    HMONITOR monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
    MONITORINFO monitor_info{sizeof(MONITORINFO)};
    if (GetMonitorInfo(monitor, &monitor_info)) {
      info->ptMaxPosition.x =
          monitor_info.rcWork.left - monitor_info.rcMonitor.left;
      info->ptMaxPosition.y =
          monitor_info.rcWork.top - monitor_info.rcMonitor.top;
      info->ptMaxSize.x =
          monitor_info.rcWork.right - monitor_info.rcWork.left;
      info->ptMaxSize.y =
          monitor_info.rcWork.bottom - monitor_info.rcWork.top;
      return 0;
    }
  }
  if (message == WM_SIZE && window_channel_) {
    const bool maximized = IsZoomed(hwnd) != FALSE;
    if (maximized != last_maximized_) {
      last_maximized_ = maximized;
      window_channel_->InvokeMethod(
          "maximizedChanged",
          std::make_unique<flutter::EncodableValue>(maximized));
    }
  }
  // Give Flutter, including plugins, an opportunity to handle window messages.
  if (flutter_controller_) {
    std::optional<LRESULT> result =
        flutter_controller_->HandleTopLevelWindowProc(hwnd, message, wparam,
                                                      lparam);
    if (result) {
      return *result;
    }
  }

  switch (message) {
    case WM_FONTCHANGE:
      flutter_controller_->engine()->ReloadSystemFonts();
      break;
  }

  return Win32Window::MessageHandler(hwnd, message, wparam, lparam);
}
