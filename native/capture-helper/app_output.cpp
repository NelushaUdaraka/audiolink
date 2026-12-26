#include "app_output.h"

#include <inspectable.h>
#include <mmdeviceapi.h>
#include <roapi.h>
#include <winstring.h>
#include <wrl/client.h>

using Microsoft::WRL::ComPtr;

namespace {

constexpr wchar_t kClass[] = L"Windows.Media.Internal.AudioPolicyConfig";
constexpr wchar_t kPrefix[] = L"\\\\?\\SWD#MMDEVAPI#";
constexpr wchar_t kOutputSuffix[] = L"#{e6327cad-dcec-4949-ae8a-991e976a79d2}";

// {ab3d4648-e242-459f-b02f-541c70306324}
constexpr GUID kInterface = {0xab3d4648, 0xe242, 0x459f, {0xb0, 0x2f, 0x54, 0x1c, 0x70, 0x30, 0x63, 0x24}};

// The first 19 methods are not used. They only keep the others in their place.
struct IAudioPolicyConfig : public IInspectable {
  virtual HRESULT STDMETHODCALLTYPE unused01() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused02() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused03() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused04() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused05() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused06() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused07() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused08() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused09() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused10() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused11() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused12() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused13() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused14() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused15() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused16() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused17() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused18() = 0;
  virtual HRESULT STDMETHODCALLTYPE unused19() = 0;
  virtual HRESULT STDMETHODCALLTYPE SetPersistedDefaultAudioEndpoint(UINT32 pid, EDataFlow flow, ERole role,
                                                                     HSTRING device) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetPersistedDefaultAudioEndpoint(UINT32 pid, EDataFlow flow, ERole role,
                                                                     HSTRING* device) = 0;
};

HRESULT openPolicy(ComPtr<IAudioPolicyConfig>& policy) {
  HSTRING name = nullptr;
  HRESULT hr = WindowsCreateString(kClass, ARRAYSIZE(kClass) - 1, &name);
  if (FAILED(hr)) return hr;
  hr = RoGetActivationFactory(name, kInterface, reinterpret_cast<void**>(policy.GetAddressOf()));
  WindowsDeleteString(name);
  return hr;
}

}  // namespace

HRESULT getAppOutput(DWORD pid, std::wstring& setting) {
  ComPtr<IAudioPolicyConfig> policy;
  HRESULT hr = openPolicy(policy);
  if (FAILED(hr)) return hr;
  HSTRING device = nullptr;
  hr = policy->GetPersistedDefaultAudioEndpoint(pid, eRender, eMultimedia, &device);
  if (FAILED(hr)) return hr;
  UINT32 length = 0;
  const wchar_t* text = WindowsGetStringRawBuffer(device, &length);
  setting.assign(text, length);
  WindowsDeleteString(device);
  return S_OK;
}

HRESULT setAppOutput(DWORD pid, const std::wstring& setting) {
  ComPtr<IAudioPolicyConfig> policy;
  HRESULT hr = openPolicy(policy);
  if (FAILED(hr)) return hr;
  HSTRING device = nullptr;
  hr = WindowsCreateString(setting.data(), static_cast<UINT32>(setting.size()), &device);
  if (FAILED(hr)) return hr;
  // The volume mixer sets these two. Calls keep following the communications device.
  hr = policy->SetPersistedDefaultAudioEndpoint(pid, eRender, eMultimedia, device);
  if (SUCCEEDED(hr)) hr = policy->SetPersistedDefaultAudioEndpoint(pid, eRender, eConsole, device);
  WindowsDeleteString(device);
  return hr;
}

std::wstring appOutputSetting(const std::wstring& deviceId) {
  return kPrefix + deviceId + kOutputSuffix;
}
