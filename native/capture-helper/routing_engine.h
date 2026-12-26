// Plays a copy of an app on other output devices.
//
// An AppRecorder hears one app and hands its sound to cables. An OutputPlayer
// plays every cable of one output device. A cable holds a short queue, because
// the two sides run on clocks of their own.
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

  // Frames that wait in the queue, and how often the queue ran dry.
  size_t queued();
  int gaps() const { return gaps_; }

 private:
  std::mutex mutex_;
  std::vector<float> queue_;
  size_t target_ = kSampleRate / 50;  // 20 ms. Grows when the sound arrives unevenly.
  bool playing_ = false;
  float level_ = 0;  // The volume that was last played, so changes are smooth.
  std::atomic<int> gaps_{0};
};

using Cables = std::vector<std::shared_ptr<Cable>>;

class AppRecorder {
 public:
  AppRecorder() = default;
  ~AppRecorder() { stop(); }

  HRESULT start(DWORD pid, Cables cables);
  void stop();
  // Windows records an app after its own volume. Cables get the sound without it.
  void setAppVolume(float volume) { appVolume_ = volume; }
  bool failed() const { return failed_; }

 private:
  void run();
  float gain();

  LoopbackStream stream_;
  Cables cables_;
  std::atomic<float> appVolume_{1};
  std::array<float, 15> recentGains_{};
  size_t packets_ = 0;
  float lastGain_ = 1;
  std::atomic<bool> failed_{false};
  HANDLE stop_ = nullptr;
  std::thread thread_;
};

class OutputPlayer {
 public:
  OutputPlayer() = default;
  ~OutputPlayer() { stop(); }

  HRESULT start(IMMDevice* device, Cables cables);
  void stop();
  // The loudest sample that Windows received since the last look, from 0 to 1.
  float peak() { return peak_.exchange(0); }
  bool failed() const { return failed_; }

 private:
  void run();
  bool fill();

  ComPtr<IAudioClient> client_;
  ComPtr<IAudioRenderClient> writer_;
  UINT32 size_ = 0;
  Cables cables_;
  std::atomic<float> peak_{0};
  std::atomic<bool> failed_{false};
  HANDLE ready_ = nullptr;
  HANDLE stop_ = nullptr;
  std::thread thread_;
};
