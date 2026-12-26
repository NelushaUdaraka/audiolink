#include "routing_engine.h"

#include <avrt.h>

#include <algorithm>
#include <cmath>

namespace {

constexpr size_t kTargetStep = kSampleRate / 100;       // 10 ms
constexpr size_t kTargetMost = kSampleRate * 6 / 100;   // 60 ms
constexpr size_t kQueueLimit = kSampleRate * 12 / 100;  // 120 ms
constexpr size_t kSlack = kSampleRate / 100;            // 10 ms
// Below this the app counts as muted, and nothing is left to make louder.
constexpr float kLowestAppVolume = 0.01f;
// Windows gives faint noise, not zeros, in place of an app that it hides.
constexpr float kNoise = 0.0003f;

// Windows gives audio threads time before everything else.
class AudioThread {
 public:
  AudioThread() : com_(CoInitializeEx(nullptr, COINIT_MULTITHREADED)) {
    DWORD index = 0;
    task_ = AvSetMmThreadCharacteristicsW(L"Pro Audio", &index);
  }
  ~AudioThread() {
    if (task_) AvRevertMmThreadCharacteristics(task_);
    if (SUCCEEDED(com_)) CoUninitialize();
  }

 private:
  HRESULT com_;
  HANDLE task_ = nullptr;
};

void stopThread(HANDLE& stop, std::thread& thread) {
  if (!stop) return;
  SetEvent(stop);
  if (thread.joinable()) thread.join();
  CloseHandle(stop);
  stop = nullptr;
}

}  // namespace

// ─── Cable ──────────────────────────────────────────────────────────────────

void Cable::write(const float* samples, size_t frames) {
  const std::lock_guard<std::mutex> lock(mutex_);
  queue_.insert(queue_.end(), samples, samples + frames * kChannels);
  const size_t limit = kQueueLimit * kChannels;
  if (queue_.size() > limit)
    queue_.erase(queue_.begin(), queue_.end() - static_cast<std::ptrdiff_t>(target_ * kChannels));
}

void Cable::addTo(float* mix, UINT32 frames) {
  if (frames == 0) return;
  const std::lock_guard<std::mutex> lock(mutex_);
  const size_t queued = queue_.size() / kChannels;
  if (!playing_) {
    if (queued < target_ + frames) return;
    playing_ = true;
    level_ = 0;
  }

  // Taking one frame more or less now and then keeps the queue level when the
  // two clocks differ. Stretching the rest over it is not audible.
  size_t take = frames;
  if (queued > target_ + frames + kSlack) take++;
  else if (queued < target_ && take > 1) take--;
  if (queued <= take) {
    playing_ = false;
    target_ = std::min(target_ + kTargetStep, kTargetMost);
    return;
  }

  const float wanted = volume;
  const float change = (wanted - level_) / static_cast<float>(frames);
  const double stride = static_cast<double>(take) / frames;
  float loudest = 0;
  for (UINT32 i = 0; i < frames; i++) {
    const double position = i * stride;
    const size_t index = static_cast<size_t>(position);
    const float part = static_cast<float>(position - static_cast<double>(index));
    level_ += change;
    for (size_t c = 0; c < kChannels; c++) {
      const float a = queue_[index * kChannels + c];
      const float b = queue_[(index + 1) * kChannels + c];
      const float sample = level_ * (a + (b - a) * part);
      mix[i * kChannels + c] += sample;
      loudest = std::max(loudest, std::fabs(sample));
    }
  }
  if (loudest > peak_) peak_ = loudest;
  level_ = wanted;
  queue_.erase(queue_.begin(), queue_.begin() + static_cast<std::ptrdiff_t>(take * kChannels));
}

// ─── Recording ──────────────────────────────────────────────────────────────

Recorder::~Recorder() {
  stopThread(stop_, thread_);
}

HRESULT Recorder::startApp(DWORD pid) {
  const char* step = "";
  const HRESULT hr = openProcessLoopback(pid, true, stream_, step, WAVE_FORMAT_IEEE_FLOAT);
  if (SUCCEEDED(hr)) start();
  return hr;
}

HRESULT Recorder::startMicrophone(IMMDevice* device) {
  const HRESULT hr = openMicrophone(device, stream_);
  if (SUCCEEDED(hr)) start();
  return hr;
}

void Recorder::start() {
  lastGain_ = 1 / std::max(appVolume_.load(), kLowestAppVolume);
  recentGains_.fill(lastGain_);
  lastSound_ = GetTickCount64();
  stop_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  thread_ = std::thread([this] { run(); });
}

void Recorder::setCables(Cables cables) {
  const std::lock_guard<std::mutex> lock(mutex_);
  cables_ = std::move(cables);
}

// A new volume reaches the recording a little later than this program. The
// lowest recent gain is the one that can never be too loud.
float Recorder::gain() {
  recentGains_[packets_++ % recentGains_.size()] = 1 / std::max(appVolume_.load(), kLowestAppVolume);
  return *std::min_element(recentGains_.begin(), recentGains_.end());
}

void Recorder::run() {
  const AudioThread thread;
  const HANDLE events[] = {stop_, stream_.ready};
  std::vector<float> packet;
  while (WaitForMultipleObjects(2, events, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    UINT32 frames = 0;
    HRESULT hr;
    while (SUCCEEDED(hr = stream_.reader->GetNextPacketSize(&frames)) && frames > 0) {
      BYTE* data = nullptr;
      DWORD flags = 0;
      hr = stream_.reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;
      const auto* source = reinterpret_cast<const float*>(data);
      packet.assign(static_cast<size_t>(frames) * kChannels, 0.0f);
      const float wanted = gain();
      const float change = (wanted - lastGain_) / static_cast<float>(frames);
      float loudest = 0;
      if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT)) {
        for (UINT32 i = 0; i < frames * kChannels; i++) loudest = std::max(loudest, std::fabs(source[i]));
        for (UINT32 i = 0; i < frames; i++) {
          const float level = lastGain_ + change * static_cast<float>(i + 1);
          for (size_t c = 0; c < kChannels; c++) packet[i * kChannels + c] = level * source[i * kChannels + c];
        }
      }
      lastGain_ = wanted;
      stream_.reader->ReleaseBuffer(frames);
      if (loudest > kNoise) lastSound_ = GetTickCount64();
      if (loudest > peak_) peak_ = loudest;
      const std::lock_guard<std::mutex> lock(mutex_);
      for (const auto& cable : cables_) cable->write(packet.data(), frames);
    }
    if (FAILED(hr)) {
      failed_ = true;
      return;
    }
  }
}

// ─── Playing on a device ────────────────────────────────────────────────────

OutputPlayer::~OutputPlayer() {
  stopThread(stop_, thread_);
  if (client_) client_->Stop();
  writer_.Reset();
  client_.Reset();
  if (ready_) CloseHandle(ready_);
}

void OutputPlayer::setCables(Cables cables) {
  const std::lock_guard<std::mutex> lock(mutex_);
  cables_ = std::move(cables);
}

HRESULT OutputPlayer::start(IMMDevice* device) {
  HRESULT hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(client_.GetAddressOf()));
  if (FAILED(hr)) return hr;
  WAVEFORMATEX format{WAVE_FORMAT_IEEE_FLOAT, kChannels, kSampleRate, kSampleRate * 8, 8, 32, 0};
  hr = client_->Initialize(AUDCLNT_SHAREMODE_SHARED,
                           AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                               AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY | AUDCLNT_STREAMFLAGS_NOPERSIST,
                           0, 0, &format, nullptr);
  if (FAILED(hr)) return hr;
  ready_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  if (FAILED(hr = client_->SetEventHandle(ready_)) || FAILED(hr = client_->GetBufferSize(&size_)) ||
      FAILED(hr = client_->GetService(IID_PPV_ARGS(&writer_))))
    return hr;
  if (!fill() || FAILED(hr = client_->Start())) return FAILED(hr) ? hr : E_FAIL;
  stop_ = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  thread_ = std::thread([this] { run(); });
  return S_OK;
}

void OutputPlayer::run() {
  const AudioThread thread;
  const HANDLE events[] = {stop_, ready_};
  while (WaitForMultipleObjects(2, events, FALSE, INFINITE) == WAIT_OBJECT_0 + 1) {
    if (!fill()) {
      failed_ = true;
      return;
    }
  }
}

bool OutputPlayer::fill() {
  UINT32 waiting = 0;
  if (FAILED(client_->GetCurrentPadding(&waiting))) return false;
  const UINT32 frames = size_ - waiting;
  if (frames == 0) return true;
  BYTE* data = nullptr;
  if (FAILED(writer_->GetBuffer(frames, &data))) return false;
  auto* mix = reinterpret_cast<float*>(data);
  const size_t samples = static_cast<size_t>(frames) * kChannels;
  std::fill(mix, mix + samples, 0.0f);
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    for (const auto& cable : cables_) cable->addTo(mix, frames);
  }
  for (size_t i = 0; i < samples; i++) mix[i] = std::clamp(mix[i], -1.0f, 1.0f);
  return SUCCEEDED(writer_->ReleaseBuffer(frames, 0));
}
