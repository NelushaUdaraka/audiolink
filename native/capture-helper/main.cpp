// AudioLink capture helper (Windows only).
//
//   capture-helper list
//       Prints the open app windows as one JSON array on stdout.
//   capture-helper foreground [--ignore-pid N]
//       Prints {"pid":N,...} on stdout each time another app comes to the front.
//   capture-helper capture --pid N --mode include|exclude
//       Writes raw audio (48 kHz, stereo, signed 16-bit little-endian) to stdout.
//       "include" captures process N and its children, "exclude" captures
//       everything else. Status events go to stderr, one JSON object per line.
//
// The long-running commands stop when stdin closes, so the helper can never
// outlive the app that started it.

#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <dwmapi.h>
#include <mmdeviceapi.h>

#include <atomic>
#include <cstdio>
#include <cwchar>
#include <string>
#include <thread>
#include <vector>

namespace {

constexpr WORD kChannels = 2;
constexpr DWORD kSampleRate = 48000;
constexpr WORD kBitsPerSample = 16;

// ─── Output ─────────────────────────────────────────────────────────────────

bool writeAll(HANDLE handle, const void* data, DWORD size) {
  const BYTE* bytes = static_cast<const BYTE*>(data);
  while (size > 0) {
    DWORD written = 0;
    if (!WriteFile(handle, bytes, size, &written, nullptr) || written == 0) return false;
    bytes += written;
    size -= written;
  }
  return true;
}

bool writeLine(DWORD stdHandle, std::string line) {
  line += '\n';
  return writeAll(GetStdHandle(stdHandle), line.data(), static_cast<DWORD>(line.size()));
}

std::string jsonString(const std::wstring& text) {
  std::string utf8;
  if (!text.empty()) {
    const int size = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()),
                                         nullptr, 0, nullptr, nullptr);
    utf8.resize(size);
    WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), utf8.data(), size,
                        nullptr, nullptr);
  }
  std::string out = "\"";
  for (const char c : utf8) {
    if (c == '"' || c == '\\') {
      out += '\\';
      out += c;
    } else if (static_cast<unsigned char>(c) < 0x20) {
      char escaped[8];
      std::snprintf(escaped, sizeof(escaped), "\\u%04x", static_cast<unsigned>(c));
      out += escaped;
    } else {
      out += c;
    }
  }
  return out + "\"";
}

int fail(const char* step, HRESULT hr) {
  char line[160];
  std::snprintf(line, sizeof(line), "{\"event\":\"error\",\"step\":\"%s\",\"hresult\":\"0x%08lx\"}",
                step, static_cast<unsigned long>(hr));
  writeLine(STD_ERROR_HANDLE, line);
  return 1;
}

// Signals `stop` once the parent closes our stdin or exits.
void stopWhenStdinCloses(HANDLE stop) {
  std::thread([stop] {
    char buffer[64];
    DWORD read = 0;
    while (ReadFile(GetStdHandle(STD_INPUT_HANDLE), buffer, sizeof(buffer), &read, nullptr) && read > 0) {
    }
    SetEvent(stop);
  }).detach();
}

// ─── App windows ────────────────────────────────────────────────────────────

std::wstring processPath(DWORD pid) {
  std::wstring path;
  if (HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)) {
    wchar_t buffer[1024];
    DWORD size = ARRAYSIZE(buffer);
    if (QueryFullProcessImageNameW(process, 0, buffer, &size)) path.assign(buffer, size);
    CloseHandle(process);
  }
  return path;
}

bool endsWith(const std::wstring& text, const wchar_t* suffix) {
  const size_t length = std::wcslen(suffix);
  return text.size() >= length && _wcsicmp(text.c_str() + text.size() - length, suffix) == 0;
}

// Microsoft Store apps are framed by ApplicationFrameHost.exe. The app itself
// owns a child window, and its process is the one that plays the audio.
DWORD appProcessId(HWND window) {
  DWORD owner = 0;
  GetWindowThreadProcessId(window, &owner);
  if (owner == 0 || !endsWith(processPath(owner), L"\\ApplicationFrameHost.exe")) return owner;

  struct Search {
    DWORD host;
    DWORD app;
  } search{owner, owner};
  EnumChildWindows(
      window,
      [](HWND child, LPARAM param) -> BOOL {
        auto* s = reinterpret_cast<Search*>(param);
        DWORD pid = 0;
        GetWindowThreadProcessId(child, &pid);
        if (pid == 0 || pid == s->host) return TRUE;
        s->app = pid;
        return FALSE;
      },
      reinterpret_cast<LPARAM>(&search));
  return search.app;
}

std::wstring windowTitle(HWND window) {
  const int length = GetWindowTextLengthW(window);
  if (length <= 0) return {};
  std::wstring title(static_cast<size_t>(length) + 1, L'\0');
  title.resize(GetWindowTextW(window, title.data(), length + 1));
  return title;
}

bool isAppWindow(HWND window) {
  if (!IsWindowVisible(window) || GetWindow(window, GW_OWNER) != nullptr) return false;
  if (GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) return false;
  DWORD cloaked = 0;
  DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked));
  if (cloaked != 0) return false;
  wchar_t className[64] = L"";
  GetClassNameW(window, className, ARRAYSIZE(className));
  // The desktop and the taskbar belong to Explorer but are not apps.
  return std::wcscmp(className, L"Progman") != 0 && std::wcscmp(className, L"WorkerW") != 0 &&
         std::wcscmp(className, L"Shell_TrayWnd") != 0;
}

std::string describeWindow(HWND window, DWORD pid) {
  return "{\"pid\":" + std::to_string(pid) + ",\"title\":" + jsonString(windowTitle(window)) +
         ",\"path\":" + jsonString(processPath(pid)) + "}";
}

int listApps() {
  std::vector<HWND> windows;
  EnumWindows(
      [](HWND window, LPARAM param) -> BOOL {
        if (isAppWindow(window) && GetWindowTextLengthW(window) > 0)
          reinterpret_cast<std::vector<HWND>*>(param)->push_back(window);
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&windows));

  std::string json = "[";
  for (const HWND window : windows) {
    const DWORD pid = appProcessId(window);
    if (pid == 0) continue;
    if (json.size() > 1) json += ',';
    json += describeWindow(window, pid);
  }
  return writeLine(STD_OUTPUT_HANDLE, json + "]") ? 0 : 1;
}

int watchForeground(DWORD ignoredPid) {
  const HANDLE stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  stopWhenStdinCloses(stop);
  DWORD current = 0;
  do {
    const HWND window = GetForegroundWindow();
    if (window == nullptr || !isAppWindow(window)) continue;
    const DWORD pid = appProcessId(window);
    if (pid == 0 || pid == ignoredPid || pid == current) continue;
    current = pid;
    if (!writeLine(STD_OUTPUT_HANDLE, describeWindow(window, pid))) break;
  } while (WaitForSingleObject(stop, 200) == WAIT_TIMEOUT);
  return 0;
}

// ─── Capture ────────────────────────────────────────────────────────────────

// Windows calls this from its own thread, so it must be marked as agile.
class ActivationHandler final : public IActivateAudioInterfaceCompletionHandler, public IAgileObject {
 public:
  ActivationHandler() : done_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {}

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** object) override {
    if (object == nullptr) return E_POINTER;
    if (iid == __uuidof(IUnknown) || iid == __uuidof(IActivateAudioInterfaceCompletionHandler)) {
      *object = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
    } else if (iid == __uuidof(IAgileObject)) {
      *object = static_cast<IAgileObject*>(this);
    } else {
      *object = nullptr;
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++references_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const ULONG left = --references_;
    if (left == 0) delete this;
    return left;
  }
  HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation*) override {
    SetEvent(done_);
    return S_OK;
  }

  bool wait(DWORD timeoutMs) const { return WaitForSingleObject(done_, timeoutMs) == WAIT_OBJECT_0; }

 private:
  ~ActivationHandler() { CloseHandle(done_); }
  std::atomic<ULONG> references_{1};
  HANDLE done_;
};

HRESULT activateLoopback(DWORD pid, bool include, IAudioClient** client) {
  AUDIOCLIENT_ACTIVATION_PARAMS params{};
  params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
  params.ProcessLoopbackParams.TargetProcessId = pid;
  params.ProcessLoopbackParams.ProcessLoopbackMode =
      include ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
              : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
  PROPVARIANT variant{};
  variant.vt = VT_BLOB;
  variant.blob.cbSize = sizeof(params);
  variant.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

  auto* handler = new ActivationHandler();
  IActivateAudioInterfaceAsyncOperation* operation = nullptr;
  HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient),
                                           &variant, handler, &operation);
  if (SUCCEEDED(hr)) {
    if (!handler->wait(5000)) {
      hr = HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    } else {
      HRESULT result = E_FAIL;
      IUnknown* activated = nullptr;
      hr = operation->GetActivateResult(&result, &activated);
      if (SUCCEEDED(hr)) hr = result;
      if (SUCCEEDED(hr))
        hr = activated->QueryInterface(__uuidof(IAudioClient), reinterpret_cast<void**>(client));
      if (activated) activated->Release();
    }
  }
  if (operation) operation->Release();
  handler->Release();
  return hr;
}

int capture(DWORD pid, bool include) {
  // In include mode the capture is pointless once the app has closed. Some
  // protected games refuse this handle; capture then runs until stopped.
  HANDLE target = nullptr;
  if (include) {
    target = OpenProcess(SYNCHRONIZE, FALSE, pid);
    if (target == nullptr && GetLastError() == ERROR_INVALID_PARAMETER) {
      writeLine(STD_ERROR_HANDLE, "{\"event\":\"target-exited\"}");
      return 0;
    }
  }

  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return fail("com", hr);

  IAudioClient* client = nullptr;
  hr = activateLoopback(pid, include, &client);
  if (FAILED(hr)) return fail("activate", hr);

  WAVEFORMATEX format{};
  format.wFormatTag = WAVE_FORMAT_PCM;
  format.nChannels = kChannels;
  format.nSamplesPerSec = kSampleRate;
  format.wBitsPerSample = kBitsPerSample;
  format.nBlockAlign = kChannels * kBitsPerSample / 8;
  format.nAvgBytesPerSec = kSampleRate * format.nBlockAlign;
  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                          AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                              AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                          0, 0, &format, nullptr);
  if (FAILED(hr)) return fail("initialize", hr);

  const HANDLE ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  hr = client->SetEventHandle(ready);
  if (FAILED(hr)) return fail("event", hr);
  IAudioCaptureClient* reader = nullptr;
  hr = client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&reader));
  if (FAILED(hr)) return fail("service", hr);
  hr = client->Start();
  if (FAILED(hr)) return fail("start", hr);
  writeLine(STD_ERROR_HANDLE, "{\"event\":\"started\"}");

  const HANDLE stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  stopWhenStdinCloses(stop);
  const HANDLE events[] = {stop, ready, target};
  const DWORD eventCount = target ? 3 : 2;
  const HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  std::vector<BYTE> silence;

  for (;;) {
    const DWORD signalled = WaitForMultipleObjects(eventCount, events, FALSE, INFINITE);
    if (signalled == WAIT_OBJECT_0 + 2) {
      writeLine(STD_ERROR_HANDLE, "{\"event\":\"target-exited\"}");
      break;
    }
    if (signalled != WAIT_OBJECT_0 + 1) break;

    UINT32 frames = 0;
    while (SUCCEEDED(hr = reader->GetNextPacketSize(&frames)) && frames > 0) {
      BYTE* data = nullptr;
      DWORD flags = 0;
      hr = reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;
      const DWORD size = frames * format.nBlockAlign;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        silence.assign(size, 0);
        data = silence.data();
      }
      const bool written = writeAll(output, data, size);
      reader->ReleaseBuffer(frames);
      if (!written) return 0;  // The app closed the pipe.
    }
    if (FAILED(hr)) return fail("read", hr);
  }

  client->Stop();
  reader->Release();
  client->Release();
  return 0;
}

int usage() {
  writeLine(STD_ERROR_HANDLE, "{\"event\":\"error\",\"step\":\"arguments\",\"hresult\":\"0x80070057\"}");
  return 2;
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  const std::wstring command = argc > 1 ? argv[1] : L"";
  DWORD pid = 0;
  std::wstring mode;
  for (int i = 2; i + 1 < argc; i += 2) {
    const std::wstring name = argv[i];
    if (name == L"--pid" || name == L"--ignore-pid") pid = std::wcstoul(argv[i + 1], nullptr, 10);
    if (name == L"--mode") mode = argv[i + 1];
  }

  if (command == L"list") return listApps();
  if (command == L"foreground") return watchForeground(pid);
  if (command == L"capture" && pid != 0 && (mode == L"include" || mode == L"exclude"))
    return capture(pid, mode == L"include");
  return usage();
}
