#include "router.h"

#include "app_output.h"
#include "app_windows.h"
#include "audio_sessions.h"
#include "output.h"
#include "routing_engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <functional>
#include <sstream>

namespace {

constexpr DWORD kTickMs = 66;
constexpr ULONGLONG kScanMs = 500;
// How long an app gets to follow a new output setting.
constexpr ULONGLONG kMoveMs = 2000;
// How long a volume needs to settle before a difference counts as the user's.
constexpr ULONGLONG kVolumeMs = 700;
constexpr ULONGLONG kHiddenMs = 2000;
// An app that was put back gets this long to show its other sessions.
constexpr ULONGLONG kRestoreMs = 10000;
constexpr ULONGLONG kExitMs = 2000;
constexpr unsigned kChosenScans = 10;
constexpr float kAudible = 0.002f;
constexpr float kSameVolume = 0.005f;

// ─── What the user wants ────────────────────────────────────────────────────

struct CableConfig {
  std::string input;
  std::wstring device;
  float volume = 1;
  bool muted = false;
  bool audible() const { return !muted && volume > 0; }
};

struct InputConfig {
  std::string id;
  bool app = false;
  std::wstring target;  // Program file or device id.
};

struct Config {
  std::vector<InputConfig> inputs;
  std::vector<CableConfig> cables;
};

std::vector<std::string> split(const std::string& line) {
  std::vector<std::string> parts;
  std::stringstream stream(line);
  for (std::string part; std::getline(stream, part, '\t');) parts.push_back(part);
  return parts;
}

float toVolume(const std::string& text) {
  return std::clamp(static_cast<float>(std::strtod(text.c_str(), nullptr)), 0.0f, 1.0f);
}

std::string number(float value) {
  char text[16];
  std::snprintf(text, sizeof(text), "%.3f", value);
  return text;
}

bool same(const std::wstring& a, const std::wstring& b) {
  return _wcsicmp(a.c_str(), b.c_str()) == 0;
}

// Joins the parts of a JSON object or array.
class Json {
 public:
  explicit Json(char open) : text_(1, open), close_(open == '{' ? '}' : ']') {}
  Json& add(const std::string& part) {
    if (text_.size() > 1) text_ += ',';
    text_ += part;
    return *this;
  }
  Json& add(const char* key, const std::string& value) { return add("\"" + std::string(key) + "\":" + value); }
  std::string done() const { return text_ + close_; }

 private:
  std::string text_;
  char close_;
};

std::string quoted(const std::string& text) {
  return jsonString(utf16(text));
}

std::string flag(bool value) {
  return value ? "true" : "false";
}

// ─── Original settings ──────────────────────────────────────────────────────

struct Original {
  std::wstring program;
  bool hasOutput = false;
  std::wstring output;
  struct Volume {
    float level = 1;
    bool muted = false;
  };
  std::map<std::wstring, Volume> volumes;  // By device.
  ULONGLONG released = 0;                  // When the app left the routing.
};

class Journal {
 public:
  explicit Journal(std::wstring path) : path_(std::move(path)) {
    std::ifstream file(path_.c_str());
    for (std::string line; std::getline(file, line);) {
      const auto parts = split(line);
      if (parts.size() < 2) continue;
      Original& app = find(utf16(parts[1]));
      if (parts[0] == "output") {
        app.hasOutput = true;
        app.output = parts.size() > 2 ? utf16(parts[2]) : L"";
      } else if (parts[0] == "volume" && parts.size() == 5) {
        app.volumes[utf16(parts[2])] = {toVolume(parts[3]), parts[4] == "1"};
      }
    }
  }

  std::vector<Original>& apps() { return apps_; }

  Original& find(const std::wstring& program) {
    for (Original& app : apps_)
      if (same(app.program, program)) return app;
    apps_.push_back({});
    apps_.back().program = program;
    return apps_.back();
  }

  // Must run before a change that it describes, so a crash cannot lose it.
  void save() {
    const std::wstring draft = path_ + L".new";
    {
      std::ofstream file(draft.c_str(), std::ios::trunc | std::ios::binary);
      for (const Original& app : apps_) {
        if (app.hasOutput) file << "output\t" << utf8(app.program) << '\t' << utf8(app.output) << '\n';
        for (const auto& [device, volume] : app.volumes)
          file << "volume\t" << utf8(app.program) << '\t' << utf8(device) << '\t' << number(volume.level) << '\t'
               << volume.muted << '\n';
      }
    }
    MoveFileExW(draft.c_str(), path_.c_str(), MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
  }

 private:
  const std::wstring path_;
  std::vector<Original> apps_;
};

// ─── Router ─────────────────────────────────────────────────────────────────

class Router {
 public:
  Router(const std::wstring& journal, std::wstring ignored) : journal_(journal), ignored_(std::move(ignored)) {}

  HRESULT open() {
    return CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator_));
  }

  void command(const std::string& line);
  void tick();
  void end() {
    config_ = {};
    ended_ = GetTickCount64();
    lastScan_ = 0;
    pending_ = 1;  // Until the next scan has counted them.
  }
  bool finished() const {
    return ended_ != 0 && (pending_ == 0 || GetTickCount64() - ended_ > kExitMs);
  }

 private:
  struct Session : AppSession {
    std::wstring program;
  };
  struct AppState {
    std::wstring main;             // The device that Windows should play the app on.
    ULONGLONG movedAt = 0;
    std::set<DWORD> moved;         // Processes that have this setting.
    bool stays = false;            // The app chose its own output and does not move.
    std::map<std::wstring, std::pair<float, bool>> volumes;  // Last set, by session.
    ULONGLONG volumeAt = 0;
    ULONGLONG unheardSince = 0;
    bool hidden = false;
    bool blocked = false;
    bool cannotMove = false;       // Windows refused the output setting.
    std::string state;
  };

  void scan();
  void readApps();
  std::wstring programOf(DWORD pid);
  std::wstring programName(const std::wstring& program);
  void applyApp(const InputConfig& input);
  void applyMicrophone(const InputConfig& input);
  void setVolumes(AppState& state, const std::vector<const Session*>& sessions, float volume, bool muted,
                  CableConfig* main);
  void remember(const Session& session);
  void connect(const std::string& source, const std::string& input, const std::vector<CableConfig*>& copies,
               std::vector<std::shared_ptr<Cable>>& cables);
  void restoreApps();
  void reportDevices();
  void reportApps();
  std::wstring chosenOutput(const std::wstring& program);
  void reportState();
  void reportLevels();
  void send(const char* event, Json json);

  // AudioLink itself, and other copies of this program that record for PC Link.
  bool isIgnored(const std::wstring& program) const {
    return program.empty() || same(program, ignored_) || same(program, self_);
  }
  std::vector<CableConfig*> cablesOf(const std::string& input) {
    std::vector<CableConfig*> found;
    for (CableConfig& cable : config_.cables)
      if (cable.input == input) found.push_back(&cable);
    return found;
  }

  ComPtr<IMMDeviceEnumerator> enumerator_;
  Journal journal_;
  const std::wstring ignored_;
  const std::wstring self_ = processPath(GetCurrentProcessId());
  Config config_;
  Config draft_;
  bool levels_ = false;
  ULONGLONG lastScan_ = 0;
  ULONGLONG ended_ = 0;
  size_t pending_ = 0;

  Devices outputs_;
  Devices microphones_;
  std::vector<Session> sessions_;
  std::map<std::wstring, std::set<DWORD>> windows_;  // Processes with a window, by program.
  std::map<DWORD, DWORD> parents_;
  std::map<DWORD, std::wstring> programs_;
  std::map<std::wstring, std::wstring> names_;
  std::map<std::wstring, std::wstring> chosen_;
  unsigned scans_ = 0;

  std::map<std::string, AppState> apps_;
  std::map<std::string, std::string> microphoneStates_;
  std::map<std::string, std::unique_ptr<Recorder>> recorders_;  // By source: a process or a microphone.
  std::map<std::string, std::string> recorderInputs_;
  std::map<std::wstring, std::unique_ptr<OutputPlayer>> players_;
  std::map<std::wstring, std::string> outputStates_;
  struct Copy {
    std::string input;
    std::wstring device;
    std::shared_ptr<Cable> cable;
  };
  std::map<std::string, Copy> copies_;  // By source and device.
  std::set<std::string> usedCopies_;
  std::map<std::string, std::string> sent_;
};

void Router::send(const char* event, Json json) {
  std::string line = json.add("event", "\"" + std::string(event) + "\"").done();
  std::string& last = sent_[event];
  if (line == last) return;
  writeLine(STD_OUTPUT_HANDLE, line);
  last = std::move(line);
}

void Router::command(const std::string& line) {
  const auto parts = split(line);
  if (parts.empty()) return;
  const std::string& name = parts[0];
  if (name == "input" && parts.size() == 4) {
    draft_.inputs.push_back({parts[1], parts[2] == "app", utf16(parts[3])});
  } else if (name == "cable" && parts.size() == 5) {
    draft_.cables.push_back({parts[1], utf16(parts[2]), toVolume(parts[3]), parts[4] == "1"});
  } else if (name == "apply") {
    config_ = std::move(draft_);
    draft_ = {};
    lastScan_ = 0;
  } else if ((name == "volume" || name == "mute") && parts.size() == 3) {
    const auto device = outputs_.find(utf16(parts[1]));
    ComPtr<IAudioEndpointVolume> volume;
    if (device == outputs_.end() ||
        FAILED(device->second->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr,
                                        reinterpret_cast<void**>(volume.GetAddressOf()))))
      return;
    if (name == "volume") volume->SetMasterVolumeLevelScalar(toVolume(parts[2]), nullptr);
    else volume->SetMute(parts[2] == "1", nullptr);
  } else if (name == "levels" && parts.size() == 2) {
    levels_ = parts[1] == "1";
  }
}

void Router::tick() {
  if (GetTickCount64() - lastScan_ >= kScanMs) {
    lastScan_ = GetTickCount64();
    scan();
  }
  if (levels_) reportLevels();
}

// Apps that show web pages play their sound from a helper program that many
// apps share. The app that started it is the one that the user knows.
std::wstring Router::programOf(DWORD pid) {
  const auto known = programs_.find(pid);
  if (known != programs_.end()) return known->second;
  std::wstring program = processPath(pid);
  DWORD owner = pid;
  for (int depth = 0; depth < 8 && program.size() > 18 &&
                      same(program.substr(program.size() - 18), L"msedgewebview2.exe"); depth++) {
    const auto parent = parents_.find(owner);
    if (parent == parents_.end()) break;
    owner = parent->second;
    const std::wstring next = processPath(owner);
    if (next.empty()) break;
    program = next;
  }
  programs_.emplace(pid, program);
  return program;
}

// The name that the program gives itself, such as "Google Chrome".
std::wstring Router::programName(const std::wstring& program) {
  const auto known = names_.find(program);
  if (known != names_.end()) return known->second;
  std::wstring name;
  DWORD unused = 0;
  const DWORD size = GetFileVersionInfoSizeW(program.c_str(), &unused);
  std::vector<BYTE> info(size);
  struct Language {
    WORD language;
    WORD codePage;
  }* languages = nullptr;
  UINT length = 0;
  if (size > 0 && GetFileVersionInfoW(program.c_str(), 0, size, info.data()) &&
      VerQueryValueW(info.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<void**>(&languages), &length) &&
      length >= sizeof(Language)) {
    wchar_t block[64];
    std::swprintf(block, ARRAYSIZE(block), L"\\StringFileInfo\\%04x%04x\\FileDescription", languages->language,
                  languages->codePage);
    wchar_t* text = nullptr;
    if (VerQueryValueW(info.data(), block, reinterpret_cast<void**>(&text), &length) && length > 1) name = text;
  }
  if (name.find_first_not_of(L' ') == std::wstring::npos) {
    name = program.substr(program.find_last_of(L'\\') + 1);
    name = name.substr(0, name.find_last_of(L'.'));
  }
  names_.emplace(program, name);
  return name;
}

void Router::readApps() {
  parents_ = processParents();
  for (auto entry = programs_.begin(); entry != programs_.end();)
    entry = parents_.count(entry->first) ? std::next(entry) : programs_.erase(entry);
  sessions_.clear();
  for (AppSession& found : appSessions(outputs_)) {
    Session session;
    static_cast<AppSession&>(session) = std::move(found);
    session.program = programOf(session.pid);
    if (!isIgnored(session.program)) sessions_.push_back(std::move(session));
  }
  windows_.clear();
  for (const HWND window : appWindows()) {
    const DWORD pid = appProcessId(window);
    const std::wstring program = pid ? programOf(pid) : L"";
    if (!isIgnored(program)) windows_[program].insert(pid);
  }
}

void Router::scan() {
  outputs_ = activeDevices(enumerator_.Get(), eRender);
  microphones_ = activeDevices(enumerator_.Get(), eCapture);
  readApps();
  restoreApps();

  // A stream that failed is opened again.
  for (auto entry = recorders_.begin(); entry != recorders_.end();)
    entry = entry->second->failed() ? recorders_.erase(entry) : std::next(entry);
  for (auto entry = players_.begin(); entry != players_.end();)
    entry = entry->second->failed() || !outputs_.count(entry->first) ? players_.erase(entry) : std::next(entry);
  outputStates_.clear();
  usedCopies_.clear();
  std::map<std::string, std::string> before;
  before.swap(recorderInputs_);

  for (const InputConfig& input : config_.inputs) {
    if (input.app) applyApp(input);
    else applyMicrophone(input);
  }
  for (auto entry = apps_.begin(); entry != apps_.end();) {
    const bool wanted = std::any_of(config_.inputs.begin(), config_.inputs.end(),
                                    [&](const InputConfig& input) { return input.app && input.id == entry->first; });
    entry = wanted ? std::next(entry) : apps_.erase(entry);
  }

  for (auto entry = copies_.begin(); entry != copies_.end();)
    entry = usedCopies_.count(entry->first) ? std::next(entry) : copies_.erase(entry);
  std::map<std::wstring, Cables> playing;
  for (const auto& [key, copy] : copies_) playing[copy.device].push_back(copy.cable);
  for (auto& [device, player] : players_) player->setCables(playing.count(device) ? playing[device] : Cables{});
  for (auto entry = players_.begin(); entry != players_.end();)
    entry = playing.count(entry->first) ? std::next(entry) : players_.erase(entry);
  for (auto entry = recorders_.begin(); entry != recorders_.end();)
    entry = recorderInputs_.count(entry->first) ? std::next(entry) : recorders_.erase(entry);

  if (ended_ != 0) return;
  reportDevices();
  reportApps();
  reportState();
}

// Plays one source on the devices of these cables.
void Router::connect(const std::string& source, const std::string& input, const std::vector<CableConfig*>& copies,
                     std::vector<std::shared_ptr<Cable>>& cables) {
  for (const CableConfig* config : copies) {
    if (!players_.count(config->device)) {
      auto player = std::make_unique<OutputPlayer>();
      const HRESULT hr = player->start(outputs_.at(config->device).Get());
      if (FAILED(hr)) {
        const bool busy = hr == AUDCLNT_E_DEVICE_IN_USE || hr == AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED;
        outputStates_[config->device] = busy ? "in-use" : "error";
        continue;
      }
      players_.emplace(config->device, std::move(player));
    }
    const std::string key = source + "\t" + utf8(config->device);
    Copy& copy = copies_[key];
    if (!copy.cable) copy = {input, config->device, std::make_shared<Cable>()};
    copy.cable->volume = config->audible() ? config->volume : 0;
    usedCopies_.insert(key);
    cables.push_back(copy.cable);
  }
}

void Router::applyMicrophone(const InputConfig& input) {
  std::string& state = microphoneStates_[input.id];
  const auto device = microphones_.find(input.target);
  if (device == microphones_.end()) {
    state = "disconnected";
    return;
  }
  state = "ok";
  std::vector<CableConfig*> copies;
  for (CableConfig* cable : cablesOf(input.id))
    if (outputs_.count(cable->device)) copies.push_back(cable);
  const std::string source = "mic " + utf8(input.target);
  if (copies.empty()) return;
  if (!recorders_.count(source)) {
    auto recorder = std::make_unique<Recorder>();
    const HRESULT hr = recorder->startMicrophone(device->second.Get());
    if (FAILED(hr)) {
      state = hr == E_ACCESSDENIED ? "no-access" : hr == AUDCLNT_E_DEVICE_IN_USE ? "in-use" : "error";
      return;
    }
    recorders_.emplace(source, std::move(recorder));
  }
  recorderInputs_[source] = input.id;
  Cables cables;
  connect(source, input.id, copies, cables);
  recorders_[source]->setCables(std::move(cables));
}

void Router::remember(const Session& session) {
  Original& original = journal_.find(session.program);
  original.released = 0;
  if (original.volumes.count(session.device)) return;
  Original::Volume volume;
  BOOL muted = FALSE;
  session.volume->GetMasterVolume(&volume.level);
  session.volume->GetMute(&muted);
  volume.muted = muted != FALSE;
  original.volumes.emplace(session.device, volume);
  journal_.save();
}

void Router::setVolumes(AppState& state, const std::vector<const Session*>& sessions, float volume, bool muted,
                        CableConfig* main) {
  const ULONGLONG now = GetTickCount64();
  // The user can also use the Windows volume mixer. The slider follows it.
  if (main && !muted && now - state.volumeAt > kVolumeMs) {
    for (const Session* session : sessions) {
      const auto last = state.volumes.find(session->id);
      float level = 0;
      if (last == state.volumes.end() || last->second.second || session->device != main->device ||
          std::fabs(last->second.first - volume) > kSameVolume || FAILED(session->volume->GetMasterVolume(&level)) ||
          std::fabs(level - volume) <= kSameVolume)
        continue;
      volume = main->volume = level;
      writeLine(STD_OUTPUT_HANDLE, Json('{').add("event", "\"volume\"").add("input", quoted(main->input))
                                       .add("device", jsonString(main->device)).add("volume", number(level)).done());
      break;
    }
  }
  std::map<std::wstring, std::pair<float, bool>> next;
  for (const Session* session : sessions) {
    remember(*session);
    const auto last = state.volumes.find(session->id);
    if (last == state.volumes.end() || std::fabs(last->second.first - volume) > kSameVolume ||
        last->second.second != muted) {
      // In this order the app is never loud for a moment.
      if (muted) session->volume->SetMute(TRUE, nullptr);
      session->volume->SetMasterVolume(volume, nullptr);
      if (!muted) session->volume->SetMute(FALSE, nullptr);
      state.volumeAt = now;
    }
    next[session->id] = {volume, muted};
  }
  state.volumes = std::move(next);
}

void Router::applyApp(const InputConfig& input) {
  AppState& state = apps_[input.id];
  const ULONGLONG now = GetTickCount64();
  std::vector<const Session*> sessions;
  std::set<DWORD> processes;
  for (const Session& session : sessions_) {
    if (!same(session.program, input.target)) continue;
    sessions.push_back(&session);
    processes.insert(session.pid);
  }
  const std::set<DWORD> audioProcesses = processes;
  for (const auto& [program, pids] : windows_)
    if (same(program, input.target)) processes.insert(pids.begin(), pids.end());
  if (processes.empty()) {
    state = {};
    state.state = "not-running";
    return;
  }

  std::wstring playsOn;  // Where the app is heard now.
  for (const Session* session : sessions)
    if (session->playing && (playsOn.empty() || session->device == state.main)) playsOn = session->device;

  // The main cable stays the same as long as it can be heard.
  CableConfig* main = nullptr;
  std::vector<CableConfig*> connected;
  for (CableConfig* cable : cablesOf(input.id))
    if (outputs_.count(cable->device)) connected.push_back(cable);
  const auto choose = [&](const std::function<bool(const CableConfig&)>& fits) {
    for (CableConfig* cable : connected)
      if (!main && fits(*cable)) main = cable;
  };
  const std::wstring current = state.main.empty() || state.stays ? playsOn : state.main;
  choose([&](const CableConfig& cable) { return cable.audible() && cable.device == current; });
  choose([](const CableConfig& cable) { return cable.audible(); });
  const bool audible = main != nullptr;
  choose([&](const CableConfig& cable) { return cable.device == current; });
  choose([](const CableConfig&) { return true; });

  const bool anyCable = !cablesOf(input.id).empty();
  const std::wstring wanted = main ? main->device : L"";
  if (wanted != state.main) {
    state.main = wanted;
    state.moved.clear();
    state.movedAt = now;
    state.stays = false;
  }
  // Without a connected cable the app keeps its device, or follows Windows
  // when its device is gone.
  state.cannotMove = false;
  if (main || anyCable) {
    for (const DWORD pid : processes) {
      if (state.moved.count(pid)) continue;
      Original& original = journal_.find(input.target);
      original.released = 0;
      if (!original.hasOutput) {
        if (FAILED(getAppOutput(pid, original.output))) {
          state.cannotMove = true;
          continue;
        }
        original.hasOutput = true;
        journal_.save();
      }
      if (SUCCEEDED(setAppOutput(pid, main ? appOutputSetting(main->device) : L""))) state.moved.insert(pid);
      else state.cannotMove = true;
    }
  }
  if (main && (playsOn.empty() || playsOn == main->device)) {
    if (!playsOn.empty()) state.stays = false;
    state.movedAt = now;
  } else if (main && !playsOn.empty() && now - state.movedAt > kMoveMs) {
    state.stays = true;
  }

  // An app that does not move is heard on its own device, with or without a cable there.
  CableConfig* direct = main;
  if (state.stays) {
    direct = nullptr;
    for (CableConfig* cable : connected)
      if (cable->device == playsOn && cable->audible()) direct = cable;
  }
  const bool heard = audible || (anyCable && !main);
  float volume = direct ? direct->volume : 0;
  if (volume == 0) {
    // No slider sets this volume, so the app keeps its own.
    const auto& own = journal_.find(input.target).volumes;
    const auto known = own.find(playsOn);
    volume = known != own.end() && known->second.level > 0 ? known->second.level : 1;
  }
  setVolumes(state, sessions, volume, !heard, direct);

  std::vector<CableConfig*> copies;
  for (CableConfig* cable : connected)
    if (cable != direct) copies.push_back(cable);
  const bool needed = std::any_of(copies.begin(), copies.end(), [](const CableConfig* cable) { return cable->audible(); });
  float peak = 0;
  for (const Session* session : sessions) {
    float level = 0;
    if (session->playing && SUCCEEDED(session->meter->GetPeakValue(&level))) peak = std::max(peak, level);
  }
  state.blocked = false;
  bool unheard = needed && peak > kAudible;
  if (needed) {
    for (const DWORD pid : audioProcesses) {
      // A process that another one started is already part of that recording.
      bool covered = false;
      DWORD parent = pid;
      for (int depth = 0; depth < 16 && !covered && parents_.count(parent); depth++) {
        parent = parents_[parent];
        covered = parent != pid && audioProcesses.count(parent) != 0;
      }
      if (covered) continue;
      const std::string source = "app " + std::to_string(pid);
      if (!recorders_.count(source)) {
        auto recorder = std::make_unique<Recorder>();
        recorder->setAppVolume(volume);
        if (FAILED(recorder->startApp(pid))) {
          state.blocked = true;
          continue;
        }
        recorders_.emplace(source, std::move(recorder));
      }
      Recorder& recorder = *recorders_[source];
      recorderInputs_[source] = input.id;
      recorder.setAppVolume(direct && direct->volume > 0 ? direct->volume : volume);
      if (now - recorder.lastSound() < kScanMs * 2) unheard = false;
      Cables cables;
      connect(source, input.id, copies, cables);
      recorder.setCables(std::move(cables));
    }
  }
  if (!unheard) {
    state.unheardSince = 0;
    if (peak > kAudible || !needed) state.hidden = false;
  } else if (state.unheardSince == 0) {
    state.unheardSince = now;
  } else if (now - state.unheardSince > kHiddenMs) {
    state.hidden = true;
  }
  state.state = state.blocked ? "blocked" : state.hidden ? "hidden" : state.cannotMove ? "cannot-move" :
                state.stays ? "own-output" : "ok";
}

// Gives apps that left the routing their own settings back.
void Router::restoreApps() {
  const ULONGLONG now = GetTickCount64();
  bool changed = false;
  auto& originals = journal_.apps();
  pending_ = 0;
  for (auto entry = originals.begin(); entry != originals.end();) {
    Original& original = *entry;
    const bool routed = std::any_of(config_.inputs.begin(), config_.inputs.end(), [&](const InputConfig& input) {
      return input.app && same(input.target, original.program);
    });
    if (routed) {
      ++entry;
      continue;
    }
    std::set<DWORD> processes;
    for (const Session& session : sessions_) {
      if (!same(session.program, original.program)) continue;
      processes.insert(session.pid);
      const auto volume = original.volumes.find(session.device);
      if (volume == original.volumes.end()) continue;
      session.volume->SetMasterVolume(volume->second.level, nullptr);
      session.volume->SetMute(volume->second.muted, nullptr);
    }
    for (const Session& session : sessions_)
      if (same(session.program, original.program)) changed |= original.volumes.erase(session.device) > 0;
    for (const auto& [program, pids] : windows_)
      if (same(program, original.program)) processes.insert(pids.begin(), pids.end());
    if (!processes.empty()) {
      if (original.released == 0) original.released = now;
      if (original.hasOutput) {
        bool done = true;
        for (const DWORD pid : processes) done &= SUCCEEDED(setAppOutput(pid, original.output));
        if (done) original.hasOutput = false;
        changed |= done;
      }
      if (now - original.released > kRestoreMs) {
        changed |= !original.volumes.empty();
        original.volumes.clear();
      }
    }
    if (!original.hasOutput && original.volumes.empty()) {
      entry = originals.erase(entry);
    } else {
      pending_++;
      ++entry;
    }
  }
  if (changed) journal_.save();
  if (ended_ == 0) send("pending", Json('{').add("count", std::to_string(pending_)));
}

// ─── Events ─────────────────────────────────────────────────────────────────

void Router::reportDevices() {
  Json outputs('['), microphones('[');
  for (const auto& [id, device] : outputs_) {
    ComPtr<IAudioEndpointVolume> volume;
    float level = 1;
    BOOL muted = FALSE;
    if (SUCCEEDED(device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr,
                                   reinterpret_cast<void**>(volume.GetAddressOf())))) {
      volume->GetMasterVolumeLevelScalar(&level);
      volume->GetMute(&muted);
    }
    outputs.add(Json('{').add("id", jsonString(id)).add("name", jsonString(deviceName(device.Get())))
                    .add("volume", number(level)).add("muted", flag(muted != FALSE)).done());
  }
  for (const auto& [id, device] : microphones_)
    microphones.add(Json('{').add("id", jsonString(id)).add("name", jsonString(deviceName(device.Get()))).done());
  ComPtr<IMMDevice> standard;
  enumerator_->GetDefaultAudioEndpoint(eRender, eConsole, &standard);
  send("devices", Json('{').add("outputs", outputs.done()).add("microphones", microphones.done())
                      .add("defaultOutput", jsonString(standard ? deviceId(standard.Get()) : L"")));
}

// The device that the user chose in Windows for a silent app, or empty.
std::wstring Router::chosenOutput(const std::wstring& program) {
  const auto known = chosen_.find(program);
  if (known != chosen_.end()) return known->second;
  std::wstring device;
  std::wstring setting;
  if (SUCCEEDED(getAppOutput(*windows_[program].begin(), setting))) {
    for (const auto& [id, output] : outputs_)
      if (same(appOutputSetting(id), setting)) device = id;
  }
  chosen_.emplace(program, device);
  return device;
}

void Router::reportApps() {
  if (++scans_ % kChosenScans == 0) chosen_.clear();
  std::map<std::wstring, const Session*> programs;
  for (const auto& [program, pids] : windows_) programs.emplace(program, nullptr);
  for (const Session& session : sessions_) {
    if (!session.playing) continue;
    const Session*& best = programs[session.program];
    if (!best) best = &session;
  }
  Json list('[');
  for (const auto& [program, session] : programs) {
    float volume = 1;
    BOOL muted = FALSE;
    if (session) {
      session->volume->GetMasterVolume(&volume);
      session->volume->GetMute(&muted);
    }
    const std::wstring output = session ? session->device : chosenOutput(program);
    list.add(Json('{').add("path", jsonString(program)).add("name", jsonString(programName(program)))
                 .add("playing", flag(session != nullptr)).add("output", jsonString(output))
                 .add("volume", number(muted ? 0 : volume)).done());
  }
  send("apps", Json('{').add("apps", list.done()));
}

void Router::reportState() {
  Json inputs('['), outputs('[');
  for (const InputConfig& input : config_.inputs)
    inputs.add(Json('{').add("id", quoted(input.id))
                   .add("state", quoted(input.app ? apps_[input.id].state : microphoneStates_[input.id])).done());
  for (const auto& [id, state] : outputStates_)
    outputs.add(Json('{').add("id", jsonString(id)).add("state", quoted(state)).done());
  send("state", Json('{').add("inputs", inputs.done()).add("outputs", outputs.done()));
}

void Router::reportLevels() {
  Json inputs('{'), cables('['), outputs('{');
  std::map<std::pair<std::string, std::wstring>, float> played;
  for (const auto& [key, copy] : copies_) {
    float& level = played[{copy.input, copy.device}];
    level = std::max(level, copy.cable->peak());
  }
  for (const InputConfig& input : config_.inputs) {
    float level = 0;
    if (input.app) {
      const AppState& state = apps_[input.id];
      for (const Session& session : sessions_) {
        float peak = 0;
        if (!same(session.program, input.target) || FAILED(session.meter->GetPeakValue(&peak))) continue;
        level = std::max(level, peak);
        const auto set = state.volumes.find(session.id);
        if (set == state.volumes.end() || set->second.second) continue;
        float& direct = played[{input.id, session.device}];
        direct = std::max(direct, peak * set->second.first);
      }
    } else {
      const auto recorder = recorders_.find("mic " + utf8(input.target));
      if (recorder != recorders_.end()) level = recorder->second->peak();
    }
    inputs.add(quoted(input.id) + ":" + number(level));
  }
  for (const auto& [cable, level] : played)
    cables.add(Json('[').add(quoted(cable.first)).add(jsonString(cable.second)).add(number(level)).done());
  for (const auto& [id, device] : outputs_) {
    ComPtr<IAudioMeterInformation> meter;
    float level = 0;
    if (SUCCEEDED(device->Activate(__uuidof(IAudioMeterInformation), CLSCTX_ALL, nullptr,
                                   reinterpret_cast<void**>(meter.GetAddressOf()))))
      meter->GetPeakValue(&level);
    outputs.add(jsonString(id) + ":" + number(level));
  }
  send("levels", Json('{').add("inputs", inputs.done()).add("cables", cables.done()).add("outputs", outputs.done()));
}

}  // namespace

int route(const std::wstring& journal, const std::wstring& ignored) {
  const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  Router router(journal, ignored);
  if (FAILED(com) || FAILED(router.open())) {
    writeLine(STD_ERROR_HANDLE, "Windows audio is not available");
    return 1;
  }

  std::mutex mutex;
  std::vector<std::string> lines;
  bool closed = false;
  const HANDLE arrived = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  std::thread reader([&] {
    std::string text;
    char buffer[4096];
    DWORD read = 0;
    while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer, sizeof(buffer), &read, nullptr) && read > 0) {
      text.append(buffer, read);
      const std::lock_guard<std::mutex> lock(mutex);
      for (size_t end; (end = text.find('\n')) != std::string::npos; text.erase(0, end + 1))
        lines.push_back(text.substr(0, end));
      SetEvent(arrived);
    }
    const std::lock_guard<std::mutex> lock(mutex);
    closed = true;
    SetEvent(arrived);
  });

  bool ending = false;
  while (!router.finished()) {
    WaitForSingleObject(arrived, kTickMs);
    std::vector<std::string> commands;
    {
      const std::lock_guard<std::mutex> lock(mutex);
      commands.swap(lines);
      if (closed && !ending) {
        ending = true;
        commands.clear();
        router.end();
      }
    }
    for (const std::string& line : commands) router.command(line);
    router.tick();
  }
  reader.join();
  CloseHandle(arrived);
  return 0;
}
