// Finds call audio that Windows hides, and gets it back.
//
// Process loopback silently leaves out streams that an app marks as
// communications, which is how Teams plays a call. Their volume meters still
// move, so an app whose meter moves while its own capture stays silent has
// hidden audio.
//
// Recording the output device itself does include calls. That also records
// AudioLink's own playback, and is silent while the device is muted, so it
// only replaces process loopback while there is hidden audio to send.
#pragma once

#include <windows.h>
#include <audiopolicy.h>
#include <endpointvolume.h>
#include <mmdeviceapi.h>

#include "loopback.h"

#include <array>
#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

// Everything one output device plays, at the level before its volume control,
// or what a recording device hears.
class DeviceRecorder {
 public:
  // Empty when it fails, with the reason in `hr`.
  static std::shared_ptr<DeviceRecorder> open(IMMDevice* device, HRESULT& hr, bool recordingDevice = false);

  // Adds the next frames to `mix`. False once the device is gone.
  bool addTo(float* mix, UINT32 frames);
  // Moves everything that has arrived to `samples`, without the queue that
  // addTo keeps. False once the device is gone.
  bool takeAll(std::vector<float>& samples);
  // Signalled when there is something to take.
  HANDLE ready() const { return stream_.ready; }
  // Tick count of the last sound, or 0.
  ULONGLONG lastSound() const { return lastSound_; }

 private:
  bool read();
  float volumeGain();
  void noteVolume();
  float gainFor(const float* samples, size_t count) const;

  LoopbackStream stream_;
  ComPtr<IAudioEndpointVolume> volume_;  // Empty when the device has its own volume control.
  ComPtr<IAudioMeterInformation> meter_;
  std::array<float, 10> recentGains_{};
  std::array<float, 20> recentPeaks_{};
  size_t packets_ = 0;
  std::vector<float> queue_;
  size_t target_ = 0;      // Frames to keep queued. Grows on a device that delivers unevenly.
  ULONGLONG emptied_ = 0;  // When the queue ran dry, until sound comes again.
  bool playing_ = false;
  std::atomic<ULONGLONG> lastSound_{0};
};

class CallAudio {
 public:
  // States: "none"    no hidden audio
  //         "sent"    hidden audio is being sent
  //         "muted"   the output device is silent, so there is nothing to send
  //         "shared"  AudioLink plays on the same device, so it cannot be recorded
  //         "app"     only one app is captured, and that app has hidden audio
  using OnState = std::function<void(const char* state)>;

  // The same process and mode as the process loopback stream it completes.
  CallAudio(DWORD pid, bool include, OnState onState);
  ~CallAudio();

  // Replaces the packet with the recorded devices while there is a call to send.
  void mixInto(int16_t* packet, UINT32 frames);

 private:
  struct Session {
    std::wstring device;
    DWORD pid = 0;
    bool inTree = false;
    ComPtr<IAudioSessionControl> control;
    ComPtr<IAudioMeterInformation> meter;
  };
  // Hears what process loopback gives for one process.
  struct Probe {
    LoopbackStream stream;
    ULONGLONG opened = 0;
    ULONGLONG lastSound = 0;
    int silentTicks = 0;
  };

  void watch();
  void scan(IMMDeviceEnumerator* enumerator);
  void check();
  bool isHidden(const Session& session, float peak);

  const DWORD pid_;
  const bool include_;
  const OnState onState_;

  // Used by the watching thread only.
  std::map<std::wstring, ComPtr<IMMDevice>> devices_;
  std::vector<Session> sessions_;
  std::map<DWORD, std::unique_ptr<Probe>> probes_;
  std::map<std::wstring, ULONGLONG> hiddenSince_;
  std::map<std::wstring, ULONGLONG> hiddenSound_;
  std::map<std::wstring, bool> ownSound_;
  std::string state_ = "none";

  // Shared with the thread that calls mixInto.
  std::mutex mutex_;
  std::map<std::wstring, std::shared_ptr<DeviceRecorder>> recorders_;
  std::atomic<bool> useDevices_{false};

  float level_ = 0;  // 0 plays process loopback, 1 the recorded devices.
  std::vector<float> mix_;
  std::vector<std::shared_ptr<DeviceRecorder>> lastRecorders_;
  HANDLE stop_;
  std::thread thread_;
};
