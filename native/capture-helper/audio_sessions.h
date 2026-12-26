// The audio devices of this PC and the apps that play on them.
#pragma once

#include <windows.h>
#include <audioclient.h>
#include <audiopolicy.h>
#include <endpointvolume.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>

#include <map>
#include <set>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

// What one process plays on one output device.
struct AppSession {
  std::wstring device;
  std::wstring id;  // Differs for each session, also within one process.
  DWORD pid = 0;
  bool playing = false;
  ComPtr<IAudioSessionControl2> control;
  ComPtr<ISimpleAudioVolume> volume;
  ComPtr<IAudioMeterInformation> meter;  // Reads the level before `volume`.
};

// The parent of each running process.
std::map<DWORD, DWORD> processParents();

// A process with all processes that it started.
std::set<DWORD> processTree(DWORD root);

std::wstring deviceId(IMMDevice* device);

// The name that Windows shows, such as "Speakers (Realtek Audio)".
std::wstring deviceName(IMMDevice* device);

using Devices = std::map<std::wstring, ComPtr<IMMDevice>>;

// The output devices or microphones that are connected now, by id.
Devices activeDevices(IMMDeviceEnumerator* enumerator, EDataFlow flow);

// The sessions of other processes on these devices.
std::vector<AppSession> appSessions(const Devices& devices);
