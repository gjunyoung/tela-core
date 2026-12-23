#ifndef RUNNER_GPU_TELEMETRY_CHANNEL_H_
#define RUNNER_GPU_TELEMETRY_CHANNEL_H_

#include <flutter/encodable_value.h>
#include <flutter/method_channel.h>

#include <memory>

// Registers the native GPU sampler used by the dashboard. NVML is loaded
// dynamically so systems without an NVIDIA driver can still run the app.
std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
CreateTelaGpuTelemetryChannel(flutter::BinaryMessenger* messenger);

#endif  // RUNNER_GPU_TELEMETRY_CHANNEL_H_
