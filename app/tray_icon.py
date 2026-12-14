"""托盘图标：直接调 Win32 Shell_NotifyIcon。

为什么不用 QSystemTrayIcon：
- 它只返回一个 isVisible() 布尔值，Shell_NotifyIcon 失败时（例如 ERROR_ACCESS_DENIED）
  外面拿不到错误码，也没法判断图标到底有没有进通知区；
- 换掉之后每次添加/更新都写日志，失败能拿到 GetLastError，出问题不用猜。

另外自己实现可以监听 TaskbarCreated：explorer 重启后自动把图标补回去。
"""
from __future__ import annotations

import ctypes
import struct
import time
from ctypes import wintypes
from pathlib import Path

from PySide6.QtCore import QBuffer, QIODevice, QObject, QPoint
from PySide6.QtGui import QCursor, QPixmap
from PySide6.QtWidgets import QMenu

WM_TRAY = 0x0402              # 托盘回调消息（必须在 WM_USER..0x7FFF 区间）
NIM_ADD, NIM_MODIFY, NIM_DELETE, NIM_SETVERSION = 0, 1, 2, 4
NIF_MESSAGE, NIF_ICON, NIF_TIP, NIF_INFO, NIF_SHOWTIP = 0x1, 0x2, 0x4, 0x10, 0x80
NIN_SELECT, NIN_KEYSELECT = 0x0400, 0x0401
WM_CONTEXTMENU = 0x007B
WM_LBUTTONUP = 0x0202
IMAGE_ICON = 1
LR_LOADFROMFILE = 0x0010

user32 = ctypes.WinDLL("user32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t]
user32.DefWindowProcW.restype = ctypes.c_ssize_t
user32.CreateWindowExW.argtypes = [
    wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID,
]
user32.CreateWindowExW.restype = wintypes.HWND
user32.LoadImageW.argtypes = [
    wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT,
    ctypes.c_int, ctypes.c_int, wintypes.UINT,
]
user32.LoadImageW.restype = wintypes.HANDLE

WNDPROC = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT,
                             ctypes.c_size_t, ctypes.c_ssize_t)


class SID_AND_ATTRIBUTES(ctypes.Structure):
    _fields_ = [("Sid", ctypes.c_void_p), ("Attributes", wintypes.DWORD)]


class GUID(ctypes.Structure):
    _fields_ = [("Data1", wintypes.DWORD), ("Data2", wintypes.WORD),
                ("Data3", wintypes.WORD), ("Data4", ctypes.c_ubyte * 8)]


class WNDCLASSW(ctypes.Structure):
    _fields_ = [("style", wintypes.UINT), ("lpfnWndProc", WNDPROC),
                ("cbClsExtra", ctypes.c_int), ("cbWndExtra", ctypes.c_int),
                ("hInstance", wintypes.HINSTANCE), ("hIcon", wintypes.HICON),
                ("hCursor", wintypes.HANDLE), ("hbrBackground", wintypes.HBRUSH),
                ("lpszMenuName", wintypes.LPCWSTR), ("lpszClassName", wintypes.LPCWSTR)]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD), ("hWnd", wintypes.HWND), ("uID", wintypes.UINT),
        ("uFlags", wintypes.UINT), ("uCallbackMessage", wintypes.UINT),
        ("hIcon", wintypes.HICON), ("szTip", wintypes.WCHAR * 128),
        ("dwState", wintypes.DWORD), ("dwStateMask", wintypes.DWORD),
        ("szInfo", wintypes.WCHAR * 256), ("uVersion", wintypes.UINT),
        ("szInfoTitle", wintypes.WCHAR * 64), ("dwInfoFlags", wintypes.DWORD),
        ("guidItem", GUID), ("hBalloonIcon", wintypes.HICON),
    ]


def _il_of(pid: int) -> str:
    """返回指定进程的完整性级别；读不到就说明它比我们权限高。"""
    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    adv.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)
    adv.GetSidSubAuthorityCount.argtypes = [ctypes.c_void_p]
    adv.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)
    adv.GetSidSubAuthority.argtypes = [ctypes.c_void_p, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]

    hproc = kernel32.OpenProcess(0x1000, False, pid)
    if not hproc:
        return "读不到(权限比它低)"
    token = wintypes.HANDLE()
    try:
        if not adv.OpenProcessToken(hproc, 0x0008, ctypes.byref(token)):
            return "unknown"
        size = wintypes.DWORD()
        adv.GetTokenInformation(token, 25, None, 0, ctypes.byref(size))
        buf = ctypes.create_string_buffer(size.value)
        if not adv.GetTokenInformation(token, 25, buf, size, ctypes.byref(size)):
            return "unknown"
        label = ctypes.cast(buf, ctypes.POINTER(SID_AND_ATTRIBUTES)).contents
        count = adv.GetSidSubAuthorityCount(label.Sid)
        rid = adv.GetSidSubAuthority(label.Sid, count[0] - 1)[0]
        return {0x1000: "Low", 0x2000: "Medium", 0x2100: "Medium+",
                0x3000: "High", 0x4000: "System"}.get(rid, hex(rid))
    finally:
        kernel32.CloseHandle(hproc)


def integrity_level() -> str:
    """当前进程的完整性级别（Low 不能创建托盘图标）。"""
    return _il_of(kernel32.GetCurrentProcessId())


def _process_name(pid: int) -> str:
    """取进程映像名（读不到就给 PID）。"""
    h = kernel32.OpenProcess(0x1000, False, pid)
    if not h:
        return f"<读不到 pid={pid}>"
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        proc = ctypes.WinDLL("kernel32")
        proc.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD,
                                                   wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
        if proc.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return Path(buf.value).name
        return f"<未知 pid={pid}>"
    finally:
        kernel32.CloseHandle(h)


def startup_report() -> str:
    """启动诊断：自己是谁、谁把我拉起来的、各自什么权限。"""
    import os
    pid = os.getpid()
    try:
        ppid = os.getppid()
    except OSError:
        ppid = 0
    parent = f"{_process_name(ppid)}(pid={ppid}, {_il_of(ppid)})" if ppid else "未知"
    return f"启动 pid={pid} 权限={integrity_level()} | 父进程={parent}"


def _write_ico(pixmap: QPixmap, path: Path) -> bool:
    """把 QPixmap 存成 .ico（PNG 压缩格式，Vista 及以上支持）。"""
    try:
        buf = QBuffer()
        buf.open(QIODevice.OpenModeFlag.WriteOnly)
        if not pixmap.toImage().save(buf, "PNG"):
            return False
        png = bytes(buf.data())
        size = pixmap.width()
        header = struct.pack("<HHH", 0, 1, 1)
        entry = struct.pack("<BBBBHHII", 0 if size >= 256 else size,
                            0 if size >= 256 else size, 0, 0, 1, 32, len(png), 22)
        path.write_bytes(header + entry + png)
        return True
    except OSError:
        return False


class TrayIcon(QObject):
    """一个可自检、可重连的托盘图标。"""

    def __init__(self, pixmap: QPixmap, tooltip: str, menu: QMenu,
                 on_activate, log_path: Path) -> None:
        super().__init__()
        self._pixmap = pixmap
        self._tooltip = tooltip
        self._menu = menu                 # 必须由调用方持有，避免被回收
        self._on_activate = on_activate
        self._log = log_path
        self._hwnd = None
        self._hicon = None
        self._added = False
        self.last_error = 0
        self._taskbar_created = user32.RegisterWindowMessageW("TaskbarCreated")
        self._proc = WNDPROC(self._wndproc)   # 保持引用，否则回调被回收

    # ---------- 日志 ----------
    def _write(self, text: str) -> None:
        try:
            stamp = time.strftime("%H:%M:%S")
            with self._log.open("a", encoding="utf-8") as fh:
                fh.write(f"[{stamp}] {text}\n")
        except OSError:
            pass

    # ---------- 窗口 ----------
    def _create_window(self) -> bool:
        hinst = kernel32.GetModuleHandleW(None)
        wc = WNDCLASSW()
        wc.lpfnWndProc = self._proc
        wc.hInstance = hinst
        wc.lpszClassName = "MyClockTrayWindow"
        if not user32.RegisterClassW(ctypes.byref(wc)):
            err = ctypes.get_last_error()
            if err != 1410:            # 1410 = 类已注册，可以继续
                self._write(f"RegisterClass 失败 err={err}")
                return False
        self._hwnd = user32.CreateWindowExW(
            0, wc.lpszClassName, "MyClockTray", 0,
            0, 0, 0, 0, None, None, hinst, None)
        if not self._hwnd:
            self._write(f"CreateWindow 失败 err={ctypes.get_last_error()}")
            return False
        return True

    def _load_icon(self) -> bool:
        ico = self._log.with_name("myclock_tray.ico")
        if _write_ico(self._pixmap, ico):
            self._hicon = user32.LoadImageW(None, str(ico), IMAGE_ICON, 0, 0, LR_LOADFROMFILE)
            if self._hicon:
                return True
            self._write(f"LoadImage 失败 err={ctypes.get_last_error()}")
        else:
            self._write("写 ico 文件失败，改用系统默认图标")
        # 退路：用系统默认应用图标，保证托盘至少能出来
        self._hicon = user32.LoadIconW(None, 32512)
        return bool(self._hicon)

    # ---------- 添加 / 移除 ----------
    def add(self) -> bool:
        if not self._create_window() or not self._load_icon():
            return False
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self._hwnd
        nid.uID = 1
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP
        nid.uCallbackMessage = WM_TRAY
        nid.hIcon = self._hicon
        nid.szTip = self._tooltip
        self._write(f"进程完整性级别: {integrity_level()}")
        ctypes.set_last_error(0)
        ok = bool(shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid)))
        err = ctypes.get_last_error()
        self._added = ok
        self.last_error = 0 if ok else err
        if ok:
            nid.uVersion = 4
            shell32.Shell_NotifyIconW(NIM_SETVERSION, ctypes.byref(nid))
            self._write("NIM_ADD 成功，图标已加入通知区")
        else:
            hint = {5: "拒绝访问：进程权限低于任务栏，或安全软件拦截",
                    0: "系统未返回错误码"}.get(err, "")
            self._write(f"NIM_ADD 失败 err={err} {hint}".strip())
        return ok

    def is_visible(self) -> bool:
        return self._added

    def remove(self) -> None:
        if not self._added or not self._hwnd:
            return
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self._hwnd
        nid.uID = 1
        shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
        self._added = False
        self.last_error = 0

    def show_message(self, title: str, text: str) -> None:
        """气泡提示（失败也无所谓，只是提示）。"""
        if not self._added:
            return
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self._hwnd
        nid.uID = 1
        nid.uFlags = NIF_INFO
        nid.szInfoTitle = title[:63]
        nid.szInfo = text[:255]
        nid.dwInfoFlags = 0x1
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    # ---------- 回调 ----------
    def _show_context_menu(self) -> None:
        try:
            self._menu.popup(QCursor.pos())
        except Exception as exc:
            self._write(f"弹出菜单失败: {exc!r}")

    def _wndproc(self, hwnd, msg, wparam, lparam):
        """窗口回调：绝对不能抛异常。

        0xC000041D（STATUS_FATAL_USER_CALLBACK_EXCEPTION）就是在这里抛出去导致的，
        打包版没有控制台，表现为"未响应→闪退"。
        """
        try:
            message = int(msg or 0)
            if message == WM_TRAY:
                event = int(lparam or 0)
                if event == WM_CONTEXTMENU:
                    self._show_context_menu()
                    return 0
                if event in (NIN_SELECT, NIN_KEYSELECT, WM_LBUTTONUP):
                    self._on_activate()
                    return 0
            elif self._taskbar_created and message == self._taskbar_created:
                self._added = False
                self.add()          # explorer 重启后把图标补回去
                return 0
        except Exception as exc:
            self._write(f"回调异常（已吞掉）: {exc!r}")
        return self._default_proc(hwnd, msg, wparam, lparam)

    @staticmethod
    def _default_proc(hwnd, msg, wparam, lparam):
        """调用 DefWindowProc；参数一律按 ctypes 类型传，失败就按系统默认返回。"""
        try:
            result = user32.DefWindowProcW(
                ctypes.c_void_p(int(hwnd or 0)),
                ctypes.c_uint(int(msg or 0)),
                ctypes.c_size_t(int(wparam or 0)),
                ctypes.c_ssize_t(int(lparam or 0)),
            )
            return int(result or 0)
        except Exception:
            # 极少数情况下取不到原值，至少别把异常抛回内核
            return 1 if int(msg or 0) == 0x0081 else 0   # WM_NCCREATE 需要返回 TRUE
