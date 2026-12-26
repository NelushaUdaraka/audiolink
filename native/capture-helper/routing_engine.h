// Plays apps and microphones on output devices.
//
// A Recorder hears one app or microphone and hands its sound to cables. An
// OutputPlayer plays every cable of one output device. A cable holds a short
// queue, because the two sides run on clocks of their own.
#pragma once

#include "loopback.h"

#include <array>
#include <atomic>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

class Cable {
 public:
  std::atomic<float> volume{1};

  void write(const float* samples, size_t frames);
  void addTo(float* mix, UINT32 frames);

  // The loudest sample since the last look, from 0 to 1.
  float peak() { return peak_.exchange(0); }

 private:
  std::mutex mutex_;
  std::vector<float> queue_;
  size_t target_ = kSampleRate / 50;  // 20 ms. Grows when the sound arrives unevenly.
  bool playing_ = false;
  float level_ = 0;  // The volume that was last played, so changes are smooth.
  std::atomic<float> peak_{0};
};

using Cables = std::vector<std::shared_ptr<Cable>>;

class Recorder {
 public:
  Recorder() = default;
  ~Recorder();

  HRESULT startApp(DWORD pid);
  HRESULT startMicrophone(IMMDevice* device);
  void setCables(Cables cables);
  // Windows records an app after its own volume. Cables get the sound without it.
  void setAppVolume(float volume) { appVolume_ = volume; }
  float peak() { return peak_.exchange(0); }
  // Tick count of the last sound, or of the start.
  ULONGLONG lastSound() const { return lastSound_; }
  bool failed() const { return failed_; }

 private:
  void start();
  void run();
  float gain();

  LoopbackStream stream_;
  std::mutex mutex_;
  Cables cables_;
  std::atomic<float> appVolume_{1};
  std::array<float, 15> recentGains_{};
  size_t packets_ = 0;
  float lastGain_ = 1;
  std::atomic<float> peak_{0};
  std::atomic<ULONGLONG> lastSound_{0};
  std::atomic<bool> failed_{false};
  HANDLE stop_ = nullptr;
  std::thread thread_;
};

class OutputPlayer {
 public:
  OutputPlayer() = default;
  ~OutputPlayer();

  HRESULT start(IMMDevice* device);
  void setCables(Cables cables);
  bool failed() const { return failed_; }

 private:
  void run();
  bool fill();

  ComPtr<IAudioClient> client_;
  ComPtr<IAudioRenderClient> writer_;
  UINT32 size_ = 0;
  std::mutex mutex_;
  Cables cables_;
  std::atomic<bool> failed_{false};
  HANDLE ready_ = nullptr;
  HANDLE stop_ = nullptr;
  std::thread thread_;
};
