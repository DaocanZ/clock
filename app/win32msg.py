"""窗口间通信的小工具：让第二个实例把已经隐藏的窗口叫回来。

不用 QLocalServer/QtNetwork（打包时容易缺模块），直接用 Win32 的全局窗口消息。
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.RegisterWindowMessageW.restype = wintypes.UINT
user32.RegisterWindowMessageW.argtypes = [wintypes.LPCWSTR]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.EnumWindows.restype = wintypes.BOOL

# 全局注册的自定义消息：两个实例拿到的是同一个值
SHOW_WINDOW_MESSAGE = user32.RegisterWindowMessageW("MyClock.ShowWindow")


class MSG(ctypes.Structure):
    _fields_ = [("hwnd", wintypes.HWND), ("message", wintypes.UINT),
                ("wParam", wintypes.WPARAM), ("lParam", wintypes.LPARAM),
                ("time", wintypes.DWORD), ("pt_x", wintypes.LONG), ("pt_y", wintypes.LONG)]


def message_id(native_message) -> int:
    """从 Qt nativeEvent 的 message 指针里取出消息号。"""
    try:
        msg = ctypes.cast(ctypes.c_void_p(int(native_message)), ctypes.POINTER(MSG)).contents
        return int(msg.message)
    except Exception:
        return 0


def post_show_window(title: str) -> bool:
    """找到已经运行的窗口（即使被隐藏），让它自己显示出来。"""
    found: list[int] = []
    EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    @EnumProc
    def _cb(hwnd, _lparam):
        length = user32.GetWindowTextLengthW(hwnd)
        if length > 0:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            if buf.value == title:
                found.append(hwnd)
                return False
        return True

    user32.EnumWindows(_cb, 0)
    if not found:
        return False
    user32.PostMessageW(found[0], SHOW_WINDOW_MESSAGE, 0, 0)
    return True
