"""启动自检：把"权限 / TEMP / 能否建目录"一次性写进日志。

为什么需要：原版单文件 exe 报 "Could not create temporary directory!"，
同时托盘图标加不进去（Shell_NotifyIcon 错误 5）。两者都指向"进程权限"和"临时目录"。
不猜，让系统把事实记下来。
"""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
from ctypes import wintypes
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000

_kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
_advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
_advapi32.GetSidSubAuthorityCount.restype = ctypes.POINTER(ctypes.c_ubyte)
_advapi32.GetSidSubAuthorityCount.argtypes = [ctypes.c_void_p]
_advapi32.GetSidSubAuthority.restype = ctypes.POINTER(wintypes.DWORD)
_advapi32.GetSidSubAuthority.argtypes = [ctypes.c_void_p, wintypes.DWORD]
_kernel32.OpenProcess.restype = wintypes.HANDLE
_kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]


class _SAA(ctypes.Structure):
    _fields_ = [("Sid", ctypes.c_void_p), ("Attributes", wintypes.DWORD)]


class _TML(ctypes.Structure):
    _fields_ = [("Label", _SAA)]


def integrity_of(pid: int) -> str:
    """读指定进程令牌的完整性级别。读不到说明对方权限比我们高。"""
    handle = _kernel32.OpenProcess(0x1000, False, pid)
    if not handle:
        return "读不到（对方权限更高）"
    token = wintypes.HANDLE()
    try:
        if not _advapi32.OpenProcessToken(handle, 0x0008, ctypes.byref(token)):
            return "无令牌"
        size = wintypes.DWORD()
        _advapi32.GetTokenInformation(token, 25, None, 0, ctypes.byref(size))
        buf = ctypes.create_string_buffer(size.value)
        if not _advapi32.GetTokenInformation(token, 25, buf, size, ctypes.byref(size)):
            return "取令牌信息失败"
        label = ctypes.cast(buf, ctypes.POINTER(_TML)).contents
        sid = label.Label.Sid
        count = _advapi32.GetSidSubAuthorityCount(sid)
        rid = _advapi32.GetSidSubAuthority(sid, count[0] - 1)[0]
        return {0x1000: "Low", 0x2000: "Medium", 0x2100: "Medium+",
                0x3000: "High", 0x4000: "System"}.get(rid, f"未知(0x{rid:04X})")
    finally:
        _kernel32.CloseHandle(handle)


_RANKS = {"Low": 0, "Medium": 1, "Medium+": 1, "High": 2, "System": 3}


def rank(level_name: str) -> int:
    """把完整性级别换成可比较的数字。"""
    return _RANKS.get(level_name.split()[0] if level_name else "", -1)


def taskbar_integrity() -> str:
    """读任务栏（Shell_TrayWnd）所属进程的完整性级别。"""
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.FindWindowW.restype = wintypes.HWND
    user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    hwnd = user32.FindWindowW("Shell_TrayWnd", None)
    if not hwnd:
        return "未知"
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return integrity_of(pid.value)


def _whoami_line() -> str:
    try:
        out = subprocess.run(
            ["whoami", "/groups"],
            capture_output=True, text=True, errors="ignore",
            creationflags=CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        ).stdout
        for line in out.splitlines():
            if "Mandatory Label" in line or "强制标签" in line:
                return " ".join(line.split())
        return "<whoami 未给出完整性级别>"
    except Exception as exc:
        return f"<whoami 失败: {exc!r}>"


def _temp_lines() -> list[str]:
    lines: list[str] = []
    for var in ("TEMP", "TMP"):
        value = os.environ.get(var, "")
        lines.append(f"{var}={value!r}")
        if not value:
            continue
        folder = Path(value)
        lines.append(f"    存在: {folder.is_dir()}")
        try:
            probe = folder / "myclock_probe_dir"
            probe.mkdir(parents=True, exist_ok=True)
            probe.rmdir()
            lines.append("    可建目录: 是")
        except OSError as exc:
            lines.append(f"    可建目录: 否（{exc.__class__.__name__}: {exc}）")
    return lines


def startup_report() -> str:
    """一行一条事实，追加进日志。"""
    from PySide6.QtCore import QStandardPaths

    own_pid = os.getpid()
    parent_pid = 0
    try:
        parent_pid = os.getppid()
    except OSError:
        pass
    parts = [
        "--- 启动自检 ---",
        f"自身 pid={own_pid} 权限={integrity_of(own_pid)}",
        f"父进程 pid={parent_pid} 权限={integrity_of(parent_pid) if parent_pid else '未知'}",
        f"whoami 交叉验证: {_whoami_line()}",
        f"可执行文件: {sys.executable if getattr(sys, 'frozen', False) else sys.argv[0]}",
        f"AppData: {QStandardPaths.writableLocation(QStandardPaths.AppDataLocation)}",
        *_temp_lines(),
    ]
    return "\n".join(parts)
