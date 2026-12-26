// Tries audio routing on this PC: copies a playing app to a second output,
// changes the app's volume, moves the app, and puts everything back.
//   routing-test                 asks what to use and what you hear
//   routing-test --auto PID      asks nothing. The copy plays on the app's own output,
//                                because a test machine can have a single sound card

#include "app_output.h"
#include "audio_sessions.h"
#include "routing_engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <iostream>
#include <mutex>
#include <string>

namespace {

using Devices = std::map<std::wstring, ComPtr<IMMDevice>>;

constexpr float kCopyVolume = 0.5f;
constexpr float kTestVolume = 0.3f;

FILE* report = nullptr;
bool automatic = false;
int failures = 0;

std::string utf8(const std::wstring& text) {
  std::string out(WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0, nullptr, nullptr), '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), static_cast<int>(out.size()), nullptr, nullptr);
  return out;
}

template <typename... Values>
void print(const char* format, Values... values) {
  for (FILE* file : {stdout, report}) {
    if (!file) continue;
    std::fprintf(file, format, values...);
    std::fflush(file);
  }
}

void result(bool ok, const std::string& name, const std::string& detail) {
  if (!ok) failures++;
  print("  [%s] %s: %s\n", ok ? "OK" : "PROBLEM", name.c_str(), detail.c_str());
}

std::string number(double value, const char* format = "%.2f") {
  char text[32];
  std::snprintf(text, sizeof(text), format, value);
  return text;
}

std::string code(HRESULT hr) {
  if (hr == AUDCLNT_E_DEVICE_IN_USE) return "another program uses this output for itself";
  char text[16];
  std::snprintf(text, sizeof(text), "0x%08lx", static_cast<unsigned long>(hr));
  return text;
}

size_t choose(const char* question, size_t count) {
  for (;;) {
    std::cout << question << " (1-" << count << "): " << std::flush;
    std::string line;
    if (!std::getline(std::cin, line)) ExitProcess(1);
    const size_t choice = std::strtoul(line.c_str(), nullptr, 10);
    if (choice >= 1 && choice <= count) return choice - 1;
  }
}

void listen(const char* question) {
  if (automatic) return;
  std::cout << "  " << question << " (y/n): " << std::flush;
  std::string line;
  std::getline(std::cin, line);
  const bool yes = !line.empty() && (line[0] == 'y' || line[0] == 'Y');
  result(yes, question, yes ? "yes" : "no");
}

std::string appName(DWORD pid) {
  wchar_t path[1024] = L"";
  DWORD size = ARRAYSIZE(path);
  if (HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)) {
    if (!QueryFullProcessImageNameW(process, 0, path, &size)) path[0] = 0;
    CloseHandle(process);
  }
  const std::wstring text = path;
  const std::string name = utf8(text.substr(text.find_last_of(L'\\') + 1));
  return name.empty() ? "process " + std::to_string(pid) : name;
}

// ─── Putting everything back ────────────────────────────────────────────────

std::mutex restoreMutex;
DWORD changedPid = 0;
std::wstring originalOutput;
std::vector<std::pair<ComPtr<ISimpleAudioVolume>, float>> originalVolumes;

HRESULT restore() {
  const std::lock_guard<std::mutex> lock(restoreMutex);
  HRESULT hr = S_OK;
  for (const auto& [volume, level] : originalVolumes) {
    const HRESULT set = volume->SetMasterVolume(level, nullptr);
    if (FAILED(set)) hr = set;
  }
  originalVolumes.clear();
  if (changedPid != 0) {
    const HRESULT set = setAppOutput(changedPid, originalOutput);
    if (FAILED(set)) hr = set;
  }
  changedPid = 0;
  return hr;
}

BOOL WINAPI onClose(DWORD) {
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  restore();
  return FALSE;
}

// ─── Measuring ──────────────────────────────────────────────────────────────

std::vector<AppSession> sessionsOf(DWORD pid, const Devices& devices) {
  std::vector<AppSession> found;
  for (AppSession& session : appSessions(devices))
    if (session.pid == pid) found.push_back(std::move(session));
  return found;
}

float loudest(const std::vector<AppSession>& sessions) {
  float most = 0;
  for (const AppSession& session : sessions) {
    float peak = 0;
    session.meter->GetPeakValue(&peak);
    most = std::max(most, peak);
  }
  return most;
}

struct Levels {
  double app = 0;
  double copy = 0;
};

Levels measure(const std::vector<AppSession>& sessions, OutputPlayer& player, int milliseconds) {
  Levels levels;
  player.peak();
  const int steps = milliseconds / 50;
  for (int i = 0; i < steps; i++) {
    Sleep(50);
    levels.app += loudest(sessions) / steps;
    levels.copy += player.peak() / steps;
  }
  return levels;
}

// Milliseconds until the app plays on the device, or -1.
int waitForMove(DWORD pid, const std::wstring& device, const Devices& devices) {
  const ULONGLONG start = GetTickCount64();
  while (GetTickCount64() - start < 5000) {
    for (const AppSession& session : sessionsOf(pid, devices)) {
      float peak = 0;
      session.meter->GetPeakValue(&peak);
      if (session.device == device && session.playing && peak > 0.001f)
        return static_cast<int>(GetTickCount64() - start);
    }
    Sleep(20);
  }
  return -1;
}

// ─── The test ───────────────────────────────────────────────────────────────

void testCopy(DWORD pid, IMMDevice* target, const std::vector<AppSession>& sessions) {
  print("\n1. Copy the app to %s output at half volume\n", automatic ? "the same" : "the second");
  auto cable = std::make_shared<Cable>();
  cable->volume = kCopyVolume;
  AppRecorder recorder;
  OutputPlayer player;
  float before = 1;
  sessions.front().volume->GetMasterVolume(&before);
  recorder.setAppVolume(before);
  HRESULT hr = player.start(target, {cable});
  if (FAILED(hr)) return result(false, "Open the output", code(hr));
  hr = recorder.start(pid, {cable});
  if (FAILED(hr)) return result(false, "Record the app", code(hr));
  Sleep(1000);

  const int gaps = cable->gaps();
  const Levels first = measure(sessions, player, automatic ? 3000 : 8000);
  result(first.copy > 0.001, "Copy plays", "app level " + number(first.app, "%.3f") + ", copy level " + number(first.copy, "%.3f"));
  result(cable->gaps() == gaps, "No gaps", std::to_string(cable->gaps() - gaps) + " gaps, " +
         number(static_cast<double>(cable->queued()) * 1000 / kSampleRate, "%.0f") + " ms waiting");
  listen("Do you hear the app on both outputs?");

  print("\n2. Turn the app itself down to 30%%. The copy must stay as loud\n");
  {
    const std::lock_guard<std::mutex> lock(restoreMutex);
    for (const AppSession& session : sessions) {
      float level = 1;
      session.volume->GetMasterVolume(&level);
      originalVolumes.emplace_back(session.volume, level);
    }
  }
  for (const AppSession& session : sessions) session.volume->SetMasterVolume(kTestVolume, nullptr);
  recorder.setAppVolume(kTestVolume);
  Sleep(700);
  const Levels second = measure(sessions, player, automatic ? 3000 : 8000);
  // Music changes all the time, so compare each copy with the app at that moment.
  const double change = first.app > 0 && first.copy > 0 && second.app > 0
                            ? (second.copy / second.app) / (first.copy / first.app) : 0;
  result(change > 0.7 && change < 1.4, "Copy keeps its volume", "changed by a factor of " + number(change));
  listen("Is the first output quieter now, and the second output the same as before?");
  result(!recorder.failed() && !player.failed(), "Routing kept running", recorder.failed() ? "recording stopped" : player.failed() ? "playing stopped" : "yes");
}

void testMove(DWORD pid, const std::wstring& from, const std::wstring& to, const Devices& devices) {
  print("\n3. Move the app to the second output\n");
  std::wstring setting;
  HRESULT hr = getAppOutput(pid, setting);
  if (FAILED(hr)) return result(false, "Read the app's output setting", code(hr));
  print("  Setting before: %s\n", setting.empty() ? "Windows default" : utf8(setting).c_str());
  {
    const std::lock_guard<std::mutex> lock(restoreMutex);
    originalOutput = setting;
    changedPid = pid;
  }
  hr = setAppOutput(pid, appOutputSetting(to));
  if (FAILED(hr)) return result(false, "Change the app's output setting", code(hr));
  std::wstring now;
  getAppOutput(pid, now);
  result(_wcsicmp(now.c_str(), appOutputSetting(to).c_str()) == 0, "Windows keeps the setting", now.empty() ? "it is empty" : "yes");
  const int there = waitForMove(pid, to, devices);
  result(there >= 0, "App plays on the second output", there >= 0 ? "after " + std::to_string(there) + " ms" : "not within 5 seconds");
  if (!automatic) Sleep(3000);
  listen("Do you hear the app only on the second output?");

  print("\n4. Put everything back\n");
  hr = restore();
  result(SUCCEEDED(hr), "Settings restored", code(hr));
  const int back = waitForMove(pid, from, devices);
  result(back >= 0, "App plays on its first output again", back >= 0 ? "after " + std::to_string(back) + " ms" : "not within 5 seconds");
}

int run(DWORD pid) {
  ComPtr<IMMDeviceEnumerator> enumerator;
  HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
  if (FAILED(hr)) {
    result(false, "Open Windows audio", code(hr));
    return 1;
  }
  const Devices devices = activeOutputs(enumerator.Get());
  print("Outputs on this PC:\n");
  for (const auto& [id, device] : devices) print("  %s\n", utf8(deviceName(device.Get())).c_str());
  if (devices.size() < 2) {
    result(false, "Second output", "this PC has only one output. Connect headphones or another device and start again");
    return 1;
  }

  std::vector<AppSession> playing;
  for (int attempt = 0; playing.empty(); attempt++) {
    std::set<DWORD> seen;
    for (AppSession& session : appSessions(devices)) {
      float peak = 0;
      session.meter->GetPeakValue(&peak);
      if (session.playing && peak > 0.001f && (pid == 0 || session.pid == pid) && seen.insert(session.pid).second)
        playing.push_back(std::move(session));
    }
    if (!playing.empty()) break;
    if (automatic && attempt > 50) {
      result(false, "Find the app", "it plays nothing");
      return 1;
    }
    if (attempt == 0 && !automatic) std::cout << "\nPlay some music now, for example in Spotify or a browser. Waiting...\n";
    Sleep(200);
  }
  size_t picked = 0;
  if (!automatic) {
    std::cout << "\nApps that play sound:\n";
    for (size_t i = 0; i < playing.size(); i++) std::cout << "  " << i + 1 << ". " << appName(playing[i].pid) << "\n";
    picked = choose("Which app do you want to test?", playing.size());
  }
  const AppSession app = playing[picked];

  std::vector<std::wstring> others;
  for (const auto& [id, device] : devices)
    if (id != app.device) others.push_back(id);
  picked = 0;
  if (!automatic) {
    std::cout << "\nOther outputs:\n";
    for (size_t i = 0; i < others.size(); i++) std::cout << "  " << i + 1 << ". " << utf8(deviceName(devices.at(others[i]).Get())) << "\n";
    picked = choose("Which one is the second output?", others.size());
  }
  const std::wstring second = others[picked];
  print("\nApp: %s\nFirst output: %s\nSecond output: %s\n", appName(app.pid).c_str(),
        utf8(deviceName(devices.at(app.device).Get())).c_str(), utf8(deviceName(devices.at(second).Get())).c_str());

  std::vector<AppSession> sessions;
  for (AppSession& session : sessionsOf(app.pid, devices))
    if (session.device == app.device) sessions.push_back(std::move(session));
  if (sessions.empty()) {
    result(false, "Find the app", "it stopped playing");
    return 1;
  }
  testCopy(app.pid, devices.at(automatic ? app.device : second).Get(), sessions);
  restore();
  testMove(app.pid, app.device, second, devices);
  return failures == 0 ? 0 : 1;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  DWORD pid = 0;
  if (argc > 2 && std::wstring(argv[1]) == L"--auto") {
    automatic = true;
    pid = std::wcstoul(argv[2], nullptr, 10);
  }
  SetConsoleOutputCP(CP_UTF8);
  if (!automatic && _wfopen_s(&report, L"routing-test-result.txt", L"wb") != 0) report = nullptr;
  SetConsoleCtrlHandler(onClose, TRUE);
  CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  print("AudioLink routing test\n\n");
  const int exitCode = run(pid);
  restore();
  print("\n%s\n", failures == 0 ? "Everything worked." : "Some parts did not work. See PROBLEM above.");
  if (report) {
    std::fclose(report);
    std::cout << "The result is saved in routing-test-result.txt, next to this program.\n";
  }
  if (!automatic) {
    std::cout << "Press Enter to close." << std::flush;
    std::string line;
    std::getline(std::cin, line);
  }
  return exitCode;
}
