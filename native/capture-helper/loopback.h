// Opens WASAPI recording streams: 48 kHz stereo, whatever the device uses.
#pragma once

#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <mmreg.h>
#include <wrl/client.h>

#include <atomic>

using Microsoft::WRL::ComPtr;

constexpr WORD kChannels = 2;
constexpr DWORD kSampleRate = 48000;

struct LoopbackStream {
  ComPtr<IAudioClient> client;
  ComPtr<IAudioCaptureClient> reader;
  HANDLE ready = nullptr;

  LoopbackStream() = default;
  LoopbackStream(const LoopbackStream&) = delete;
  LoopbackStream& operator=(const LoopbackStream&) = delete;
  ~LoopbackStream() { close(); }

  void close() {
    if (client) client->Stop();
    reader.Reset();
    client.Reset();
    if (ready) CloseHandle(ready);
    ready = nullptr;
  }
};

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

inline HRESULT activateProcessLoopback(DWORD pid, bool include, IAudioClient** client) {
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

// `step` names the call that failed.
inline HRESULT startLoopback(LoopbackStream& stream, WORD formatTag, const char*& step,
                             DWORD kind = AUDCLNT_STREAMFLAGS_LOOPBACK) {
  WAVEFORMATEX format{};
  format.wFormatTag = formatTag;
  format.nChannels = kChannels;
  format.nSamplesPerSec = kSampleRate;
  format.wBitsPerSample = formatTag == WAVE_FORMAT_IEEE_FLOAT ? 32 : 16;
  format.nBlockAlign = format.nChannels * format.wBitsPerSample / 8;
  format.nAvgBytesPerSec = kSampleRate * format.nBlockAlign;

  constexpr REFERENCE_TIME kBuffer = 200 * 10000;  // 200 ms, in 100 ns units
  step = "initialize";
  HRESULT hr = stream.client->Initialize(
      AUDCLNT_SHAREMODE_SHARED,
      kind | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
          AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
      kBuffer, 0, &format, nullptr);
  if (FAILED(hr)) return hr;
  step = "event";
  stream.ready = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  hr = stream.client->SetEventHandle(stream.ready);
  if (FAILED(hr)) return hr;
  step = "service";
  hr = stream.client->GetService(IID_PPV_ARGS(&stream.reader));
  if (FAILED(hr)) return hr;
  step = "start";
  return stream.client->Start();
}

// Audio of one process tree, or of everything except that tree. Signed 16-bit
// unless `formatTag` asks for 32-bit float.
inline HRESULT openProcessLoopback(DWORD pid, bool include, LoopbackStream& stream, const char*& step,
                                   WORD formatTag = WAVE_FORMAT_PCM) {
  step = "activate";
  const HRESULT hr = activateProcessLoopback(pid, include, stream.client.GetAddressOf());
  return FAILED(hr) ? hr : startLoopback(stream, formatTag, step);
}

// 32-bit float audio of everything that one output device plays.
inline HRESULT openDeviceLoopback(IMMDevice* device, LoopbackStream& stream) {
  const char* step = "";
  const HRESULT hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                      reinterpret_cast<void**>(stream.client.GetAddressOf()));
  return FAILED(hr) ? hr : startLoopback(stream, WAVE_FORMAT_IEEE_FLOAT, step);
}

// 32-bit float audio of a microphone or other recording device.
inline HRESULT openMicrophone(IMMDevice* device, LoopbackStream& stream) {
  const char* step = "";
  const HRESULT hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                      reinterpret_cast<void**>(stream.client.GetAddressOf()));
  return FAILED(hr) ? hr : startLoopback(stream, WAVE_FORMAT_IEEE_FLOAT, step, 0);
}
