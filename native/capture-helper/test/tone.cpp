// Test aid, not part of the app: plays a tone the way a given kind of app does.
//   tone call|media FREQUENCY          plays on the default output device
//   tone follow FREQUENCY              also moves when Windows changes the app's output
//                                      A third part sets the app's own volume, from 0 to 1
//   tone enable|disable DEVICE_ID     connects or disconnects an output, as the Windows Sound settings do
//   tone volume LEVEL_DB|mute|unmute   sets that device's volume

#include "../loopback.h"

#include <endpointvolume.h>

#include <cmath>
#include <cstdio>
#include <string>

// DEVINTERFACE_AUDIO_RENDER, which stands for the default output of this app.
constexpr GUID kDefaultOutput = {0xe6327cad, 0xdcec, 0x4949, {0xae, 0x8a, 0x99, 0x1e, 0x97, 0x6a, 0x79, 0xd2}};

// Windows does not document this interface. The Sound settings use it.
struct __declspec(uuid("f8679f50-850a-41cf-9c72-430f290290c8")) PolicyConfig : IUnknown {
  virtual HRESULT STDMETHODCALLTYPE unused0() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused1() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused2() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused3() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused4() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused5() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused6() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused7() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused8() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused9() = 0;
  virtual HRESULT STDMETHODCALLTYPE setDefaultEndpoint(PCWSTR device, ERole role) = 0;
  virtual HRESULT STDMETHODCALLTYPE setEndpointVisibility(PCWSTR device, BOOL visible) = 0;
};
constexpr GUID kPolicyConfigClient = {0x870af99c, 0x171d, 0x4f9e, {0xaf, 0x0d, 0xe6, 0x3d, 0xf4, 0x0c, 0x2b, 0xc9}};

static void check(HRESULT hr, const char* step) {
  if (SUCCEEDED(hr)) return;
  std::fprintf(stderr, "%s failed: 0x%08lx\n", step, static_cast<unsigned long>(hr));
  ExitProcess(1);
}

// Streams that are opened this way move by themselves.
static HRESULT activateDefaultOutput(IAudioClient2** client) {
  LPOLESTR path = nullptr;
  HRESULT hr = StringFromIID(kDefaultOutput, &path);
  if (FAILED(hr)) return hr;
  auto* handler = new ActivationHandler();
  ComPtr<IActivateAudioInterfaceAsyncOperation> operation;
  hr = ActivateAudioInterfaceAsync(path, __uuidof(IAudioClient2), nullptr, handler, &operation);
  CoTaskMemFree(path);
  if (SUCCEEDED(hr) && !handler->wait(5000)) hr = HRESULT_FROM_WIN32(ERROR_TIMEOUT);
  HRESULT result = E_FAIL;
  ComPtr<IUnknown> activated;
  if (SUCCEEDED(hr)) hr = operation->GetActivateResult(&result, &activated);
  if (SUCCEEDED(hr)) hr = result;
  if (SUCCEEDED(hr)) hr = activated->QueryInterface(__uuidof(IAudioClient2), reinterpret_cast<void**>(client));
  handler->Release();
  return hr;
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 3) return 2;
  const std::wstring command = argv[1];
  const std::wstring value = argv[2];
  check(CoInitializeEx(nullptr, COINIT_MULTITHREADED), "com");

  if (command == L"enable" || command == L"disable") {
    ComPtr<PolicyConfig> policy;
    check(CoCreateInstance(kPolicyConfigClient, nullptr, CLSCTX_ALL, __uuidof(PolicyConfig),
                           reinterpret_cast<void**>(policy.GetAddressOf())), "policy");
    check(policy->setEndpointVisibility(value.c_str(), command == L"enable"), "device state");
    return 0;
  }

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
  if (command == L"follow") {
    check(activateDefaultOutput(&client), "activate default");
  } else {
    check(device->Activate(__uuidof(IAudioClient2), CLSCTX_ALL, nullptr,
                           reinterpret_cast<void**>(client.GetAddressOf())), "activate");
  }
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
  if (argc > 3) {
    ComPtr<ISimpleAudioVolume> own;
    check(client->GetService(IID_PPV_ARGS(&own)), "own volume");
    check(own->SetMasterVolume(static_cast<float>(_wtof(argv[3])), nullptr), "own level");
  }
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
