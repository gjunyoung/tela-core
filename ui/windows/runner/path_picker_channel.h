#ifndef RUNNER_PATH_PICKER_CHANNEL_H_
#define RUNNER_PATH_PICKER_CHANNEL_H_

#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>

#include <memory>

// Registers the native Windows file/folder picker used by the setup and
// settings screens. The channel is intentionally implemented in the runner so
// the app does not need a Flutter plugin/symlink setup on Windows.
std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
CreateTelaPathPickerChannel(flutter::BinaryMessenger* messenger);

#endif  // RUNNER_PATH_PICKER_CHANNEL_H_
