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
//       Windows leaves call audio (Teams and others) out of this capture;
//       call_audio.h explains how "exclude" gets it back.
//   capture-helper devices
//       Prints the output and recording devices as one JSON array on stdout.
//   capture-helper capture --device ID
//       Writes what this output device plays, or this recording device hears.
//       "target-exited" says that the device is not connected.
//   capture-helper route --journal FILE [--ignore PROGRAM]
//       Routes apps and microphones to output devices. router.h has the details.
//
// The long-running commands stop when stdin closes, so the helper can never
// outlive the app that started it.

#include <windows.h>

#include "app_windows.h"
#include "audio_sessions.h"
#include "call_audio.h"
#include "loopback.h"
#include "output.h"
#include "router.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cwchar>
#include <string>
#include <thread>
#include <vector>

namespace {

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

std::string describeWindow(HWND window, DWORD pid) {
  return "{\"pid\":" + std::to_string(pid) + ",\"title\":" + jsonString(windowTitle(window)) +
         ",\"path\":" + jsonString(processPath(pid)) + "}";
}

int listApps() {
  std::string json = "[";
  for (const HWND window : appWindows()) {
    const DWORD pid = appProcessId(window);
    if (pid == 0) continue;
    if (json.size() > 1) json += ',';
    json += describeWindow(window, pid);
  }
  return writeLine(STD_OUTPUT_HANDLE, json + "]") ? 0 : 1;
}

int listDevices() {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return fail("com", hr);
  ComPtr<IMMDeviceEnumerator> enumerator;
  hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
  if (FAILED(hr)) return fail("enumerator", hr);
  std::string json = "[";
  for (const EDataFlow flow : {eRender, eCapture}) {
    for (const auto& [id, device] : activeDevices(enumerator.Get(), flow)) {
      if (json.size() > 1) json += ',';
      json += "{\"id\":" + jsonString(id) + ",\"label\":" + jsonString(deviceName(device.Get())) +
              ",\"input\":" + (flow == eCapture ? "true" : "false") + "}";
    }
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

  LoopbackStream stream;
  const char* step = "";
  hr = openProcessLoopback(pid, include, stream, step);
  if (FAILED(hr)) return fail(step, hr);
  writeLine(STD_ERROR_HANDLE, "{\"event\":\"started\"}");

  const HANDLE stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  stopWhenStdinCloses(stop);
  const HANDLE events[] = {stop, stream.ready, target};
  const DWORD eventCount = target ? 3 : 2;
  const HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
  std::vector<int16_t> packet;
  CallAudio calls(pid, include, [](const char* state) {
    writeLine(STD_ERROR_HANDLE, std::string("{\"event\":\"calls\",\"state\":\"") + state + "\"}");
  });

  for (;;) {
    const DWORD signalled = WaitForMultipleObjects(eventCount, events, FALSE, INFINITE);
    if (signalled == WAIT_OBJECT_0 + 2) {
      writeLine(STD_ERROR_HANDLE, "{\"event\":\"target-exited\"}");
      break;
    }
    if (signalled != WAIT_OBJECT_0 + 1) break;

    UINT32 frames = 0;
    while (SUCCEEDED(hr = stream.reader->GetNextPacketSize(&frames)) && frames > 0) {
      BYTE* data = nullptr;
      DWORD flags = 0;
      hr = stream.reader->GetBuffer(&data, &frames, &flags, nullptr, nullptr);
      if (FAILED(hr)) break;
      const size_t samples = static_cast<size_t>(frames) * kChannels;
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
        packet.assign(samples, 0);
      } else {
        const auto* source = reinterpret_cast<const int16_t*>(data);
        packet.assign(source, source + samples);
      }
      stream.reader->ReleaseBuffer(frames);
      calls.mixInto(packet.data(), frames);
      // The write fails once the app has closed the pipe.
      if (!writeAll(output, packet.data(), static_cast<DWORD>(samples * sizeof(int16_t)))) return 0;
    }
    if (FAILED(hr)) return fail("read", hr);
  }
  return 0;
}

int captureDevice(const std::wstring& id) {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  if (FAILED(hr)) return fail("com", hr);
  const auto gone = [] {
    writeLine(STD_ERROR_HANDLE, "{\"event\":\"target-exited\"}");
    return 0;
  };
  ComPtr<IMMDeviceEnumerator> enumerator;
  hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator));
  if (FAILED(hr)) return fail("enumerator", hr);
  ComPtr<IMMDevice> device;
  ComPtr<IMMEndpoint> endpoint;
  DWORD state = 0;
  EDataFlow flow = eRender;
  if (FAILED(enumerator->GetDevice(id.c_str(), &device)) || FAILED(device->GetState(&state)) ||
      state != DEVICE_STATE_ACTIVE || FAILED(device.As(&endpoint)) || FAILED(endpoint->GetDataFlow(&flow)))
    return gone();

  const auto recorder = DeviceRecorder::open(device.Get(), hr, flow == eCapture);
  if (hr == AUDCLNT_E_DEVICE_INVALIDATED) return gone();
  if (!recorder) return fail("device", hr);
  writeLine(STD_ERROR_HANDLE, "{\"event\":\"started\"}");

  const HANDLE stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  stopWhenStdinCloses(stop);
  const HANDLE events[] = {stop, recorder->ready()};
  std::vector<float> samples;
  std::vector<int16_t> packet;
  // A device that is unplugged stops signalling, so it is also asked now and then.
  while (WaitForMultipleObjects(2, events, FALSE, 500) != WAIT_OBJECT_0) {
    if (!recorder->takeAll(samples)) return gone();
    packet.resize(samples.size());
    std::transform(samples.begin(), samples.end(), packet.begin(), [](float sample) {
      return static_cast<int16_t>(std::lround(std::clamp(sample, -1.0f, 1.0f) * 32767.0f));
    });
    if (!writeAll(GetStdHandle(STD_OUTPUT_HANDLE), packet.data(), static_cast<DWORD>(packet.size() * sizeof(int16_t))))
      return 0;  // The app has closed the pipe.
  }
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
  std::wstring mode, device, journal, ignored;
  for (int i = 2; i + 1 < argc; i += 2) {
    const std::wstring name = argv[i];
    if (name == L"--pid" || name == L"--ignore-pid") pid = std::wcstoul(argv[i + 1], nullptr, 10);
    if (name == L"--mode") mode = argv[i + 1];
    if (name == L"--device") device = argv[i + 1];
    if (name == L"--journal") journal = argv[i + 1];
    if (name == L"--ignore") ignored = argv[i + 1];
  }

  if (command == L"list") return listApps();
  if (command == L"devices") return listDevices();
  if (command == L"capture" && !device.empty()) return captureDevice(device);
  if (command == L"foreground") return watchForeground(pid);
  if (command == L"capture" && pid != 0 && (mode == L"include" || mode == L"exclude"))
    return capture(pid, mode == L"include");
  if (command == L"route" && !journal.empty()) return route(journal, ignored);
  return usage();
}
