#include "audio_sessions.h"

#include <propsys.h>
#include <tlhelp32.h>

namespace {

// PKEY_Device_FriendlyName. The header that defines it needs a library of its own.
constexpr PROPERTYKEY kFriendlyName = {
    {0xa45c254e, 0xdf1c, 0x4efd, {0x80, 0x20, 0x67, 0xd1, 0x46, 0xa8, 0x50, 0xe0}}, 14};

}  // namespace

std::map<DWORD, DWORD> processParents() {
  std::map<DWORD, DWORD> parents;
  const HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return parents;
  PROCESSENTRY32W entry{};
  entry.dwSize = sizeof(entry);
  for (BOOL more = Process32FirstW(snapshot, &entry); more; more = Process32NextW(snapshot, &entry))
    parents.emplace(entry.th32ProcessID, entry.th32ParentProcessID);
  CloseHandle(snapshot);
  return parents;
}

std::set<DWORD> processTree(DWORD root) {
  std::multimap<DWORD, DWORD> children;
  for (const auto& [pid, parent] : processParents()) children.emplace(parent, pid);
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

std::wstring deviceName(IMMDevice* device) {
  ComPtr<IPropertyStore> properties;
  if (FAILED(device->OpenPropertyStore(STGM_READ, &properties))) return {};
  PROPVARIANT value{};
  std::wstring name;
  if (SUCCEEDED(properties->GetValue(kFriendlyName, &value)) && value.vt == VT_LPWSTR) name = value.pwszVal;
  PropVariantClear(&value);
  return name;
}

Devices activeDevices(IMMDeviceEnumerator* enumerator, EDataFlow flow) {
  Devices devices;
  ComPtr<IMMDeviceCollection> collection;
  UINT count = 0;
  if (SUCCEEDED(enumerator->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &collection)))
    collection->GetCount(&count);
  for (UINT i = 0; i < count; i++) {
    ComPtr<IMMDevice> device;
    if (FAILED(collection->Item(i, &device))) continue;
    const std::wstring id = deviceId(device.Get());
    if (!id.empty()) devices.emplace(id, device);
  }
  return devices;
}

std::vector<AppSession> appSessions(const Devices& devices) {
  std::vector<AppSession> found;
  for (const auto& [id, device] : devices) {
    ComPtr<IAudioSessionManager2> manager;
    ComPtr<IAudioSessionEnumerator> list;
    int count = 0;
    if (FAILED(device->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(manager.GetAddressOf()))) ||
        FAILED(manager->GetSessionEnumerator(&list)) || FAILED(list->GetCount(&count)))
      continue;
    for (int i = 0; i < count; i++) {
      AppSession session;
      ComPtr<IAudioSessionControl> control;
      AudioSessionState state = AudioSessionStateInactive;
      if (FAILED(list->GetSession(i, &control)) || FAILED(control.As(&session.control)) ||
          FAILED(session.control->GetProcessId(&session.pid)) || session.pid == 0 ||
          session.pid == GetCurrentProcessId() || FAILED(control.As(&session.volume)) ||
          FAILED(control.As(&session.meter)) || FAILED(control->GetState(&state)) ||
          state == AudioSessionStateExpired)
        continue;
      LPWSTR name = nullptr;
      if (SUCCEEDED(session.control->GetSessionInstanceIdentifier(&name))) session.id = name;
      CoTaskMemFree(name);
      session.device = id;
      session.playing = state == AudioSessionStateActive;
      found.push_back(std::move(session));
    }
  }
  return found;
}
