#include "app_windows.h"

#include <dwmapi.h>

#include <cwchar>

std::wstring processPath(DWORD pid) {
  std::wstring path;
  if (HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)) {
    wchar_t buffer[1024];
    DWORD size = ARRAYSIZE(buffer);
    if (QueryFullProcessImageNameW(process, 0, buffer, &size)) path.assign(buffer, size);
    CloseHandle(process);
  }
  return path;
}

static bool endsWith(const std::wstring& text, const wchar_t* suffix) {
  const size_t length = std::wcslen(suffix);
  return text.size() >= length && _wcsicmp(text.c_str() + text.size() - length, suffix) == 0;
}

// Microsoft Store apps are framed by ApplicationFrameHost.exe. The app itself
// owns a child window, and its process is the one that plays the audio.
DWORD appProcessId(HWND window) {
  DWORD owner = 0;
  GetWindowThreadProcessId(window, &owner);
  if (owner == 0 || !endsWith(processPath(owner), L"\\ApplicationFrameHost.exe")) return owner;

  struct Search {
    DWORD host;
    DWORD app;
  } search{owner, owner};
  EnumChildWindows(
      window,
      [](HWND child, LPARAM param) -> BOOL {
        auto* s = reinterpret_cast<Search*>(param);
        DWORD pid = 0;
        GetWindowThreadProcessId(child, &pid);
        if (pid == 0 || pid == s->host) return TRUE;
        s->app = pid;
        return FALSE;
      },
      reinterpret_cast<LPARAM>(&search));
  return search.app;
}

std::wstring windowTitle(HWND window) {
  const int length = GetWindowTextLengthW(window);
  if (length <= 0) return {};
  std::wstring title(static_cast<size_t>(length) + 1, L'\0');
  title.resize(GetWindowTextW(window, title.data(), length + 1));
  return title;
}

bool isAppWindow(HWND window) {
  if (!IsWindowVisible(window) || GetWindow(window, GW_OWNER) != nullptr) return false;
  if (GetWindowLongPtrW(window, GWL_EXSTYLE) & WS_EX_TOOLWINDOW) return false;
  DWORD cloaked = 0;
  DwmGetWindowAttribute(window, DWMWA_CLOAKED, &cloaked, sizeof(cloaked));
  if (cloaked != 0) return false;
  wchar_t className[64] = L"";
  GetClassNameW(window, className, ARRAYSIZE(className));
  // The desktop and the taskbar belong to Explorer but are not apps.
  return std::wcscmp(className, L"Progman") != 0 && std::wcscmp(className, L"WorkerW") != 0 &&
         std::wcscmp(className, L"Shell_TrayWnd") != 0;
}

std::vector<HWND> appWindows() {
  std::vector<HWND> windows;
  EnumWindows(
      [](HWND window, LPARAM param) -> BOOL {
        if (isAppWindow(window) && GetWindowTextLengthW(window) > 0)
          reinterpret_cast<std::vector<HWND>*>(param)->push_back(window);
        return TRUE;
      },
      reinterpret_cast<LPARAM>(&windows));
  return windows;
}
