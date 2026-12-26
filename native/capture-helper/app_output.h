// The output device that Windows keeps for one app, the same setting as in the
// Windows volume mixer.
//
// Microsoft does not document this interface. EarTrumpet, SoundSwitch and
// others use it the same way. It is the Windows 11 version, which is also the
// oldest Windows that can capture a single app.
#pragma once

#include <windows.h>

#include <string>

// An empty setting means that the app follows the Windows default output.
// It is kept as Windows gives it, so it can be put back unchanged.
HRESULT getAppOutput(DWORD pid, std::wstring& setting);
HRESULT setAppOutput(DWORD pid, const std::wstring& setting);

// The setting that sends an app to the output device with this id.
std::wstring appOutputSetting(const std::wstring& deviceId);
