// The open app windows, as the taskbar shows them.
#pragma once

#include <windows.h>

#include <string>
#include <vector>

// The program file of a process, or empty when Windows does not tell.
std::wstring processPath(DWORD pid);

bool isAppWindow(HWND window);
std::vector<HWND> appWindows();
std::wstring windowTitle(HWND window);

// The process that plays the audio of this window's app.
DWORD appProcessId(HWND window);
