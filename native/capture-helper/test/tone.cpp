// Test aid, not part of the app: plays a tone the way a given kind of app does.
//   tone call|media FREQUENCY          plays on the default output device
//   tone volume LEVEL_DB|mute|unmute   sets that device's volume

#include <windows.h>
#include <audioclient.h>
#include <endpointvolume.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <wrl/client.h>

#include <cmath>
#include <cstdio>
#include <string>

using Microsoft::WRL::ComPtr;

static void check(HRESULT hr, const char* step) {
  if (SUCCEEDED(hr)) return;
  std::fprintf(stderr, "%s failed: 0x%08lx\n", step, static_cast<unsigned long>(hr));
  ExitProcess(1);
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 3) return 2;
  const std::wstring command = argv[1];
  const std::wstring value = argv[2];
  check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "com");
  ComPtr<IMMDeviceEnumerator> enumerator;
  ComPtr<IMMDevice> device;
  check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&enumerator)), "enumerator");
  check(enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device), "default device");

  if (command == L"volume") {
    ComPtr<IAudioEndpointVolume> volume;
    check(device->Activate(__uuidof(IAudioEndpointVolume), CLSCTX_ALL, nullptr,
                           reinterpret_cast<void**>(volume.GetAddressOf())), "volume");
    if (value == L"mute" || value == L"unmute") {
      check(volume->SetMute(value == L"mute", nullptr), "mute");
    } else {
      check(volume->SetMasterVolumeLevel(static_cast<float>(_wtof(value.c_str())), nullptr), "level");
    }
    DWORD hardware = 0;
    float level = 0;
    volume->QueryHardwareSupport(&hardware);
    volume->GetMasterVolumeLevel(&level);
    std::printf("volume %.1f dB, hardware support %lu\n", level, hardware);
    return 0;
  }

  ComPtr<IAudioClient2> client;
  check(device->Activate(__uuidof(IAudioClient2), CLSCTX_ALL, nullptr,
                         reinterpret_cast<void**>(client.GetAddressOf())), "activate");
  AudioClientProperties properties{};
  properties.cbSize = sizeof(properties);
  properties.eCategory = command == L"call" ? AudioCategory_Communications : AudioCategory_Media;
  check(client->SetClientProperties(&properties), "category");

  WAVEFORMATEX format{WAVE_FORMAT_IEEE_FLOAT, 2, 48000, 48000 * 8, 8, 32, 0};
  check(client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                           AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                           300 * 10000, 0, &format, nullptr), "initialize");
  ComPtr<IAudioRenderClient> writer;
  UINT32 size = 0;
  check(client->GetBufferSize(&size), "size");
  check(client->GetService(IID_PPV_ARGS(&writer)), "service");
  check(client->Start(), "start");

  const double step = 2 * 3.14159265358979 * _wtof(value.c_str()) / 48000;
  double phase = 0;
  for (;;) {  // Until the test ends this process.
    UINT32 queued = 0;
    check(client->GetCurrentPadding(&queued), "padding");
    if (queued == 0 && phase > 0) std::fprintf(stderr, "tone: this machine was too slow, the test sound has a gap\n");
    if (const UINT32 frames = size - queued) {
      BYTE* data = nullptr;
      check(writer->GetBuffer(frames, &data), "buffer");
      auto* samples = reinterpret_cast<float*>(data);
      for (UINT32 i = 0; i < frames; i++, phase += step)
        samples[2 * i] = samples[2 * i + 1] = static_cast<float>(0.2 * std::sin(phase));
      check(writer->ReleaseBuffer(frames, 0), "release");
    }
    Sleep(20);
  }
}
