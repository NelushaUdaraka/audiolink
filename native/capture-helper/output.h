// Writes audio and lines of JSON to the app that started this helper.
#pragma once

#include <windows.h>

#include <string>

bool writeAll(HANDLE handle, const void* data, DWORD size);
bool writeLine(DWORD stdHandle, std::string line);

std::string utf8(const std::wstring& text);
std::wstring utf16(const std::string& text);
// The text as a JSON string, with its quotes.
std::string jsonString(const std::wstring& text);
