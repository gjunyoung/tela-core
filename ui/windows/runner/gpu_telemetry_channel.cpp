#include "gpu_telemetry_channel.h"

#include <windows.h>

#include <cstdlib>
#include <memory>
#include <string>

#include <flutter/method_call.h>
#include <flutter/method_result.h>
#include <flutter/standard_method_codec.h>

namespace {

constexpr int kNvmlSuccess = 0;

using NvmlDevice = void*;

struct NvmlUtilization {
  unsigned int gpu;
  unsigned int memory;
};

struct NvmlMemory {
  unsigned long long total;
  unsigned long long free;
  unsigned long long used;
};

using NvmlInit = int (*)();
using NvmlDeviceGetCount = int (*)(unsigned int*);
using NvmlDeviceGetHandle = int (*)(unsigned int, NvmlDevice*);
using NvmlDeviceGetUtilization = int (*)(NvmlDevice, NvmlUtilization*);
using NvmlDeviceGetMemory = int (*)(NvmlDevice, NvmlMemory*);
using NvmlDeviceGetName = int (*)(NvmlDevice, char*, unsigned int);
using NvmlDeviceGetTemperature = int (*)(NvmlDevice, unsigned int, unsigned int*);
using NvmlDeviceGetPowerUsage = int (*)(NvmlDevice, unsigned int*);

template <typename T>
T LoadFunction(HMODULE library, const char* name) {
  return reinterpret_cast<T>(GetProcAddress(library, name));
}

// Resolves the first device in CUDA_VISIBLE_DEVICES when it is a numeric list.
unsigned int PreferredDeviceIndex(unsigned int count) {
  char* raw = nullptr;
  size_t length = 0;
  if (_dupenv_s(&raw, &length, "CUDA_VISIBLE_DEVICES") != 0 || raw == nullptr) {
    return 0;
  }
  const std::string visible(raw);
  free(raw);
  if (visible.empty()) return 0;
  if (visible == "-1") return count;
  if (visible[0] < '0' || visible[0] > '9') return 0;
  char* end = nullptr;
  const unsigned long index = std::strtoul(visible.c_str(), &end, 10);
  if (index >= count) return 0;
  return static_cast<unsigned int>(index);
}

class NvmlSampler {
 public:
  static NvmlSampler& Instance() {
    static NvmlSampler sampler;
    return sampler;
  }

  bool Sample(flutter::EncodableMap* sample) {
    if (!EnsureLoaded()) return false;

    NvmlMemory memory{};
    if (get_memory_(device_, &memory) != kNvmlSuccess || memory.total == 0) {
      return false;
    }
    NvmlUtilization utilization{};
    if (get_utilization_(device_, &utilization) != kNvmlSuccess) {
      return false;
    }

    sample->insert_or_assign(flutter::EncodableValue("available"),
                             flutter::EncodableValue(true));
    sample->insert_or_assign(flutter::EncodableValue("name"),
                             flutter::EncodableValue(name_));
    sample->insert_or_assign(flutter::EncodableValue("index"),
                             flutter::EncodableValue(index_));
    sample->insert_or_assign(
        flutter::EncodableValue("utilizationPercent"),
        flutter::EncodableValue(static_cast<double>(utilization.gpu)));
    sample->insert_or_assign(
        flutter::EncodableValue("memoryControllerPercent"),
        flutter::EncodableValue(static_cast<double>(utilization.memory)));
    sample->insert_or_assign(
        flutter::EncodableValue("memoryUsedBytes"),
        flutter::EncodableValue(static_cast<double>(memory.used)));
    sample->insert_or_assign(
        flutter::EncodableValue("memoryTotalBytes"),
        flutter::EncodableValue(static_cast<double>(memory.total)));

    if (get_temperature_ != nullptr) {
      unsigned int temperature = 0;
      if (get_temperature_(device_, 0, &temperature) == kNvmlSuccess) {
        sample->insert_or_assign(
            flutter::EncodableValue("temperatureC"),
            flutter::EncodableValue(static_cast<double>(temperature)));
      }
    }
    if (get_power_ != nullptr) {
      unsigned int milliwatts = 0;
      if (get_power_(device_, &milliwatts) == kNvmlSuccess) {
        sample->insert_or_assign(
            flutter::EncodableValue("powerWatts"),
            flutter::EncodableValue(static_cast<double>(milliwatts) / 1000.0));
      }
    }
    return true;
  }

 private:
  bool EnsureLoaded() {
    if (initialized_) return true;
    if (attempted_) return false;
    attempted_ = true;

    library_ = LoadLibraryW(L"nvml.dll");
    if (library_ == nullptr) return false;

    init_ = LoadFunction<NvmlInit>(library_, "nvmlInit_v2");
    if (init_ == nullptr) {
      init_ = LoadFunction<NvmlInit>(library_, "nvmlInit");
    }
    get_count_ = LoadFunction<NvmlDeviceGetCount>(
        library_, "nvmlDeviceGetCount_v2");
    if (get_count_ == nullptr) {
      get_count_ =
          LoadFunction<NvmlDeviceGetCount>(library_, "nvmlDeviceGetCount");
    }
    get_handle_ = LoadFunction<NvmlDeviceGetHandle>(
        library_, "nvmlDeviceGetHandleByIndex_v2");
    if (get_handle_ == nullptr) {
      get_handle_ = LoadFunction<NvmlDeviceGetHandle>(
          library_, "nvmlDeviceGetHandleByIndex");
    }
    get_utilization_ = LoadFunction<NvmlDeviceGetUtilization>(
        library_, "nvmlDeviceGetUtilizationRates");
    get_memory_ =
        LoadFunction<NvmlDeviceGetMemory>(library_, "nvmlDeviceGetMemoryInfo");
    get_name_ = LoadFunction<NvmlDeviceGetName>(
        library_, "nvmlDeviceGetName");
    get_temperature_ = LoadFunction<NvmlDeviceGetTemperature>(
        library_, "nvmlDeviceGetTemperature");
    get_power_ = LoadFunction<NvmlDeviceGetPowerUsage>(
        library_, "nvmlDeviceGetPowerUsage");

    if (init_ == nullptr || get_count_ == nullptr || get_handle_ == nullptr ||
        get_utilization_ == nullptr || get_memory_ == nullptr ||
        get_name_ == nullptr) {
      return false;
    }
    if (init_() != kNvmlSuccess) return false;

    unsigned int count = 0;
    if (get_count_(&count) != kNvmlSuccess || count == 0) return false;
    index_ = PreferredDeviceIndex(count);
    if (index_ >= count) return false;
    if (get_handle_(index_, &device_) != kNvmlSuccess) return false;

    char name[96] = {};
    if (get_name_(device_, name, sizeof(name)) == kNvmlSuccess) {
      name_ = name;
    }
    initialized_ = true;
    return true;
  }

  HMODULE library_ = nullptr;
  bool attempted_ = false;
  bool initialized_ = false;
  NvmlDevice device_ = nullptr;
  unsigned int index_ = 0;
  std::string name_;

  NvmlInit init_ = nullptr;
  NvmlDeviceGetCount get_count_ = nullptr;
  NvmlDeviceGetHandle get_handle_ = nullptr;
  NvmlDeviceGetUtilization get_utilization_ = nullptr;
  NvmlDeviceGetMemory get_memory_ = nullptr;
  NvmlDeviceGetName get_name_ = nullptr;
  NvmlDeviceGetTemperature get_temperature_ = nullptr;
  NvmlDeviceGetPowerUsage get_power_ = nullptr;
};

}  // namespace

std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>>
CreateTelaGpuTelemetryChannel(flutter::BinaryMessenger* messenger) {
  auto channel =
      std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
          messenger, "tela_core/gpu",
          &flutter::StandardMethodCodec::GetInstance());
  channel->SetMethodCallHandler(
      [](const flutter::MethodCall<flutter::EncodableValue>& call,
         std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
             result) {
        if (call.method_name() == "systemMemory") {
          MEMORYSTATUSEX memory{};
          memory.dwLength = sizeof(memory);
          if (!GlobalMemoryStatusEx(&memory)) {
            result->Success();
            return;
          }
          flutter::EncodableMap sample;
          sample.insert_or_assign(
              flutter::EncodableValue("usedBytes"),
              flutter::EncodableValue(static_cast<double>(
                  memory.ullTotalPhys - memory.ullAvailPhys)));
          sample.insert_or_assign(
              flutter::EncodableValue("totalBytes"),
              flutter::EncodableValue(
                  static_cast<double>(memory.ullTotalPhys)));
          result->Success(flutter::EncodableValue(std::move(sample)));
          return;
        }
        if (call.method_name() != "sample") {
          result->NotImplemented();
          return;
        }
        flutter::EncodableMap sample;
        if (NvmlSampler::Instance().Sample(&sample)) {
          result->Success(flutter::EncodableValue(std::move(sample)));
        } else {
          result->Success();
        }
      });
  return channel;
}
