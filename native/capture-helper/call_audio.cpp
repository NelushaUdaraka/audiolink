#include "call_audio.h"

#include <tlhelp32.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <set>

namespace {

constexpr DWORD kTickMs = 50;
constexpr int kTicksPerScan = 5;
constexpr float kAudible = 0.002f;
// Process loopback gives faint noise, not zeros, in place of hidden audio.
constexpr int kHeard = 8;
// A call is hidden after this many ticks with a moving meter and a silent capture.
constexpr int kHiddenTicks = 4;
// Process loopback needs a moment before its first sound arrives.
constexpr ULONGLONG kProbeStartMs = 400;
constexpr ULONGLONG kRecentMs = 300;
// How long a device may stay silent during a call before it counts as muted.
constexpr ULONGLONG kMutedMs = 1500;

constexpr size_t kQueueStart = kSampleRate * 3 / 100;  // 30 ms
constexpr size_t kQueueStep = kSampleRate / 100;       // 10 ms
constexpr size_t kQueueMost = kSampleRate * 8 / 100;   // 80 ms
constexpr size_t kQueueLimit = kSampleRate * 3 / 20;   // 150 ms
// Sound that comes back this soon was late, not over.
constexpr ULONGLONG kLateMs = 200;
constexpr size_t kQueueSlack = kSampleRate / 100;      // 10 ms
constexpr float kMaxGainDb = 70;

bool active(IAudioSessionControl* control) {
  AudioSessionState state = AudioSessionStateInactive;
  return SUCCEEDED(control->GetState(&state)) && state == AudioSessionStateActive;
}

std::set<DWORD> processTree(DWORD root) {
  std::multimap<DWORD, DWORD> children;
  const HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot != INVALID_HANDLE_VALUE) {
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof(entry);
    for (BOOL more = Process32FirstW(snapshot, &entry); more; more = Process32NextW(snapshot, &entry))
      children.emplace(entry.th32ParentProcessID, entry.th32ProcessID);
    CloseHandle(snapshot);
  }
  std::set<DWORD> tree{root};
  std::vector<DWORD> open{root};
  while (!open.empty()) {
    const DWORD parent = open.back();
    open.pop_back();
    const auto range = children.equal_range(parent);
    for (auto child = range.first; child != range.second; ++child)
      if (tree.insert(child->second).second) open.push_back(child->second);
  }
  return tree;
}

std::wstring deviceId(IMMDevice* device) {
  LPWSTR text = nullptr;
  if (FAILED(device->GetId(&text))) return {};
  std::wstring id = text;
  CoTaskMemFree(text);
  return id;
}

}  // namespace

// ─── One output device ──────────────────────────────────────────────────────

std::shared_ptr<DeviceRecorder> DeviceRecorder::open(IMMDevice* device) {
  auto recorder = std::make_shared<DeviceRecorder>();
  if (FAILED(openDeviceLoopback(device, recorder->stream_))) return nullptr;
  ComPtr<IAudioEndpointVolume> volume;
  DWORD hardware = 0;
  if (SUCCEEDED(device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr,
                                 reinterpret_cast<void**>(volume.GetAddressOf()))) &&
      SUCCEEDED(volume->QueryHardwareSupport(&hardware)) && !(hardware & ENDPOINT_HARDWARE_SUPPORT_VOLUME))
    recorder->volume_ = volume;
  if (recorder->volume_) device->Activate(__uuidof(IAudioMeterInformation), CLSCTX_ALL, nullptr,
                                          reinterpret_cast<void**>(recorder->meter_.GetAddressOf()));
  recorder->target_ = kQueueStart;
  recorder->recentGains_.fill(recorder->volumeGain());
  return recorder;
}

// Windows applies the volume before loopback unless the hardware does it.
float DeviceRecorder::volumeGain() {
  float level = 0;
  if (!meter_ || FAILED(volume_->GetMasterVolumeLevel(&level))) return 1;
  return std::pow(10.0f, std::clamp(-level, 0.0f, kMaxGainDb) / 20);
}

bool DeviceRecorder::read() {
  UINT32 frames = 0;
  HRESULT hr;
  while (SUCCEEDED(hr = stream_.reader->GetNextPacketSize(&frames)) && frames > 0) {
    BYTE* data = nullptr;
    DWORD flags = 0;
    hr = stream_.reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
    if (FAILED(hr)) break;
    const size_t samples = static_cast<size_t>(frames) * kChannels;
    {  // DBG
      static bool was = false;
      const auto* f = reinterpret_cast<const float*>(data);
      float m = 0;
      if (!(flags & 2)) for (size_t i = 0; i < samples; i++) m = std::max(m, std::fabs(f[i]));
      if ((flags & 1) || (m < 0.1f) != was) fprintf(stderr, "DBG packet %u flags %lu peak %.3f queued %zu at out %zu\n", frames, flags, m, queue_.size() / 2, packets_);
      was = m < 0.1f;
    }
    if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
      queue_.insert(queue_.end(), samples, 0.0f);
    } else {
      const auto* source = reinterpret_cast<const float*>(data);
      queue_.insert(queue_.end(), source, source + samples);
      if (std::any_of(source, source + samples, [](float sample) { return std::fabs(sample) > 1e-7f; }))
        lastSound_ = GetTickCount64();
    }
    stream_.reader->ReleaseBuffer(frames);
  }
  return SUCCEEDED(hr);
}

bool DeviceRecorder::addTo(float* mix, UINT32 frames) {
  if (!read()) return false;

  // The volume can change before or after the samples it applies to, so the
  // lowest recent gain is the one that can never be too loud.
  recentGains_[packets_ % recentGains_.size()] = volumeGain();
  float peak = 0;
  if (meter_) meter_->GetPeakValue(&peak);
  recentPeaks_[packets_ % recentPeaks_.size()] = peak;
  packets_++;

  size_t queued = queue_.size() / kChannels;
  if (queued > kQueueLimit) {
    queue_.erase(queue_.begin(), queue_.end() - static_cast<std::ptrdiff_t>(target_ * kChannels));
    queued = target_;
  }
  if (!playing_) {
    if (queued > 0 && emptied_ != 0) {
      if (GetTickCount64() - emptied_ < kLateMs) target_ = std::min(target_ + kQueueStep, kQueueMost);
      fprintf(stderr, "DBG late, target %zu\n", target_);
      emptied_ = 0;
    }
    if (queued < target_ + frames) return true;
    queue_.erase(queue_.begin(), queue_.end() - static_cast<std::ptrdiff_t>((target_ + frames) * kChannels));
    queued = target_ + frames;
  }

  // The device has its own clock. Taking one frame more or less now and then
  // keeps the queue level, and stretching the rest over it is not audible.
  size_t take = frames;
  if (queued > target_ + frames + kQueueSlack) take++;
  else if (queued + kQueueSlack < target_ + frames && take > 1) take--;
  playing_ = queued > take;
  if (!playing_) {  // Nothing plays on this device right now.
    queue_.clear();
    emptied_ = GetTickCount64();
    return true;
  }

  // The meter reads the level before the volume control. Staying near it keeps
  // the sound safe on a device that does not apply its volume before loopback.
  float gain = *std::min_element(recentGains_.begin(), recentGains_.end());
  if (gain > 1) {
    float loudest = 0;
    for (size_t i = 0; i < take * kChannels; i++) loudest = std::max(loudest, std::fabs(queue_[i]));
    const float limit = 1.25f * *std::max_element(recentPeaks_.begin(), recentPeaks_.end());
    if (gain * loudest > limit) gain = std::max(1.0f, limit / loudest);
  }

  const double stride = static_cast<double>(take) / frames;
  for (UINT32 i = 0; i < frames; i++) {
    const double position = i * stride;
    const size_t index = static_cast<size_t>(position);
    const float part = static_cast<float>(position - static_cast<double>(index));
    for (size_t c = 0; c < kChannels; c++) {
      const float a = queue_[index * kChannels + c];
      const float b = queue_[(index + 1) * kChannels + c];
      mix[i * kChannels + c] += gain * (a + (b - a) * part);
    }
  }
  queue_.erase(queue_.begin(), queue_.begin() + static_cast<std::ptrdiff_t>(take * kChannels));
  return true;
}

// ─── Finding hidden audio ───────────────────────────────────────────────────

CallAudio::CallAudio(DWORD pid, bool include, OnState onState)
    : pid_(pid), include_(include), onState_(std::move(onState)), stop_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
  thread_ = std::thread([this] { watch(); });
}

CallAudio::~CallAudio() {
  SetEvent(stop_);
  thread_.join();
  CloseHandle(stop_);
}

void CallAudio::watch() {
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return;
  {
    ComPtr<IMMDeviceEnumerator> enumerator;
    if (SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator)))) {
      int tick = 0;
      do {
        if (tick++ % kTicksPerScan == 0) scan(enumerator.Get());
        check();
      } while (WaitForSingleObject(stop_, kTickMs) == WAIT_TIMEOUT);
    }
    sessions_.clear();
    probes_.clear();
    devices_.clear();
  }
  CoUninitialize();
}

void CallAudio::scan(IMMDeviceEnumerator* enumerator) {
  devices_.clear();
  sessions_.clear();
  const auto add = [this](ComPtr<IMMDevice> device) {
    const std::wstring id = deviceId(device.Get());
    if (!id.empty()) devices_.emplace(id, device);
  };
  ComPtr<IMMDeviceCollection> collection;
  UINT count = 0;
  if (SUCCEEDED(enumerator->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &collection)))
    collection->GetCount(&count);
  for (UINT i = 0; i < count; i++) {
    ComPtr<IMMDevice> device;
    if (SUCCEEDED(collection->Item(i, &device))) add(device);
  }
  // Windows 11 can leave the hands-free side of a Bluetooth headset off that list.
  ComPtr<IMMDevice> forCalls;
  if (SUCCEEDED(enumerator->GetDefaultAudioEndpoint(eRender, eCommunications, &forCalls))) add(forCalls);

  const std::set<DWORD> tree = processTree(pid_);
  for (const auto& [id, device] : devices_) {
    ComPtr<IAudioSessionManager2> manager;
    ComPtr<IAudioSessionEnumerator> list;
    int sessions = 0;
    if (FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(manager.GetAddressOf()))) ||
        FAILED(manager->GetSessionEnumerator(&list)) || FAILED(list->GetCount(&sessions)))
      continue;
    for (int i = 0; i < sessions; i++) {
      Session session;
      ComPtr<IAudioSessionControl2> details;
      if (FAILED(list->GetSession(i, &session.control)) || !active(session.control.Get()) ||
          FAILED(session.control.As(&details)) || FAILED(details->GetProcessId(&session.pid)) || session.pid == 0 ||
          session.pid == GetCurrentProcessId() ||  // Our own recording shows up as a session too.
          FAILED(session.control.As(&session.meter)))
        continue;
      session.device = id;
      session.inTree = tree.count(session.pid) != 0;
      sessions_.push_back(std::move(session));
    }
  }
}

// Compares the meter of a session with what process loopback gives for it.
bool CallAudio::isHidden(const Session& session, float peak) {
  auto& probe = probes_[session.pid];
  const ULONGLONG now = GetTickCount64();
  if (!probe) {
    if (peak < kAudible) {
      probes_.erase(session.pid);
      return false;
    }
    probe = std::make_unique<Probe>();
    probe->opened = now;
    const char* step = "";
    if (FAILED(openProcessLoopback(session.pid, true, probe->stream, step))) probe->stream.reader.Reset();
  }
  if (!probe->stream.reader) return false;

  UINT32 frames = 0;
  while (SUCCEEDED(probe->stream.reader->GetNextPacketSize(&frames)) && frames > 0) {
    BYTE* data = nullptr;
    DWORD flags = 0;
    if (FAILED(probe->stream.reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
    const auto* samples = reinterpret_cast<const int16_t*>(data);
    if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT) &&
        std::any_of(samples, samples + static_cast<size_t>(frames) * kChannels, 
                    [](int16_t sample) { return std::abs(sample) >= kHeard; }))
      probe->lastSound = now;
    probe->stream.reader->ReleaseBuffer(frames);
  }
  if (now - probe->lastSound < kRecentMs) probe->silentTicks = 0;
  else if (peak >= kAudible && now - probe->opened >= kProbeStartMs) probe->silentTicks++;
  return probe->silentTicks >= kHiddenTicks;
}

void CallAudio::check() {
  const ULONGLONG now = GetTickCount64();
  std::set<DWORD> pids;
  std::set<std::wstring> hidden, inUse, own;
  for (const Session& session : sessions_) {
    if (!active(session.control.Get())) continue;
    float peak = 0;
    session.meter->GetPeakValue(&peak);
    if (session.inTree && !include_) {  // AudioLink itself
      own.insert(session.device);
      if (peak >= kAudible) ownSound_[session.device] = true;
      continue;
    }
    if (include_ && !session.inTree) continue;
    pids.insert(session.pid);
    inUse.insert(session.device);
    const std::wstring key = session.device + L"|" + std::to_wstring(session.pid);
    // A pause in the call must not switch the capture back and forth.
    if (hiddenSince_.count(key) || isHidden(session, peak)) {
      hiddenSince_.emplace(key, now);
      hidden.insert(session.device);
      if (peak >= kAudible) hiddenSound_[session.device] = now;
    }
  }

  // Forget what has stopped playing.
  const auto forget = [](auto& map, const auto& keep) {
    for (auto entry = map.begin(); entry != map.end();) entry = keep(entry->first) ? std::next(entry) : map.erase(entry);
  };
  forget(probes_, [&](DWORD pid) { return pids.count(pid) != 0; });
  forget(ownSound_, [&](const std::wstring& id) { return own.count(id) != 0; });
  forget(hiddenSound_, [&](const std::wstring& id) { return hidden.count(id) != 0; });
  forget(hiddenSince_, [&](const std::wstring& key) {
    return hidden.count(key.substr(0, key.find(L'|'))) != 0 &&
           pids.count(std::wcstoul(key.c_str() + key.find(L'|') + 1, nullptr, 10)) != 0;
  });

  std::string state = "none";
  bool send = false;
  std::map<std::wstring, std::shared_ptr<DeviceRecorder>> wanted;
  if (!hidden.empty() && include_) {
    state = "app";
  } else if (!hidden.empty()) {
    {
      const std::lock_guard<std::mutex> lock(mutex_);
      wanted = recorders_;
    }
    const auto usable = [&](const std::wstring& id) { return inUse.count(id) != 0 && !ownSound_.count(id); };
    forget(wanted, usable);
    for (const std::wstring& id : inUse) {
      const auto device = devices_.find(id);
      if (!usable(id) || wanted.count(id) || device == devices_.end()) continue;
      if (auto recorder = DeviceRecorder::open(device->second.Get())) wanted.emplace(id, recorder);
    }

    state = "shared";
    for (const std::wstring& id : hidden) {
      const auto recorder = wanted.find(id);
      if (recorder == wanted.end()) continue;
      const ULONGLONG heard = recorder->second->lastSound();
      const auto played = hiddenSound_.find(id);
      const bool silent = heard == 0 || (played != hiddenSound_.end() && played->second > heard + kMutedMs);
      if (!silent) send = true;
      else if (state == "shared") state = "muted";
    }
    if (send) state = "sent";
    // A device needs a moment to deliver its first sound.
    const bool opening = std::any_of(hiddenSince_.begin(), hiddenSince_.end(),
                                     [&](const auto& entry) { return now - entry.second < kMutedMs; });
    if (state == "muted" && opening) state = state_;
  }
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    recorders_.swap(wanted);
  }
  useDevices_ = send;
  if (state != state_) {
    state_ = state;
    onState_(state_.c_str());
  }
}

// ─── Mixing ─────────────────────────────────────────────────────────────────

void CallAudio::mixInto(int16_t* packet, UINT32 frames) {
  std::vector<std::shared_ptr<DeviceRecorder>> recorders;
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    for (const auto& entry : recorders_) recorders.push_back(entry.second);
  }
  const float from = level_;
  static size_t out = 0;  // DBG
  static size_t count = 0;
  if (recorders.size() != count) fprintf(stderr, "DBG recorders %zu at ms %zu\n", count = recorders.size(), out / 48);
  static ULONGLONG lastMix = GetTickCount64();
  if (GetTickCount64() - lastMix > 40) fprintf(stderr, "DBG stall %llu at ms %zu\n", GetTickCount64() - lastMix, out / 48);
  lastMix = GetTickCount64();
  out += frames;
  level_ = useDevices_ && !recorders.empty() ? 1.0f : 0.0f;
  // The devices are let go when the call ends, but still have to fade out.
  if (recorders.empty() && from > 0) recorders = lastRecorders_;
  lastRecorders_ = recorders;
  if (recorders.empty() && from == 0) return;

  mix_.assign(static_cast<size_t>(frames) * kChannels, 0.0f);
  for (const auto& recorder : recorders) {
    if (recorder->addTo(mix_.data(), frames)) continue;
    const std::lock_guard<std::mutex> lock(mutex_);  // Unplugged. The next check opens what replaced it.
    for (auto entry = recorders_.begin(); entry != recorders_.end();)
      entry = entry->second == recorder ? recorders_.erase(entry) : std::next(entry);
  }
  if (level_ == 0) lastRecorders_.clear();
  if (from == 0 && level_ == 0) return;
  for (UINT32 i = 0; i < frames; i++) {
    const float level = from + (level_ - from) * static_cast<float>(i + 1) / static_cast<float>(frames);
    for (size_t c = 0; c < kChannels; c++) {
      const size_t n = i * kChannels + c;
      const float sample = packet[n] * (1 - level) + mix_[n] * 32767.0f * level;
      packet[n] = static_cast<int16_t>(std::lround(std::clamp(sample, -32768.0f, 32767.0f)));
    }
  }
}
