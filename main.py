"""程序入口：运行"我的时钟"桌面应用。

用法：python main.py
"""
import sys

from PySide6.QtWidgets import QApplication, QMessageBox

from app.main_window import MainWindow
from app.style import apply_theme

# Windows 命名互斥体句柄，进程存活期间必须一直持有
_MUTEX_HANDLE = None


def _is_only_instance() -> bool:
    """是否为本机唯一实例。

    这个程序点关闭只是最小化到托盘、不退出；没有这道判断的话，用户会以为
    已经关掉而反复双击图标，最后好几个实例同时读写同一份数据文件互相覆盖。

    Windows 用命名互斥体（不落文件、进程结束自动释放）；其它平台返回 True。
    """
    global _MUTEX_HANDLE
    if sys.platform != "win32":
        return True
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
        ctypes.set_last_error(0)
        handle = kernel32.CreateMutexW(None, False, "Local\\MyClock.SingleInstance")
        error = ctypes.get_last_error()
        if not handle:
            return True  # 拿不到互斥体就别挡着用户用
        if error == 183:  # ERROR_ALREADY_EXISTS
            kernel32.CloseHandle(handle)
            return False
        _MUTEX_HANDLE = handle
        return True
    except Exception:
        return True


def _crash_log_path():
    from pathlib import Path as _P
    if getattr(sys, "frozen", False):
        return _P(sys.executable).resolve().parent / "crash.log"
    return _P(__file__).resolve().parent / "crash.log"


def _install_crash_log() -> None:
    """windowed 版没有控制台，把 stdout/stderr 和未捕获异常都写进 crash.log。"""
    import traceback
    try:
        if sys.stderr is None or sys.stdout is None:
            fh = open(_crash_log_path(), "a", encoding="utf-8", buffering=1)
            if sys.stderr is None:
                sys.stderr = fh
            if sys.stdout is None:
                sys.stdout = fh
    except OSError:
        pass

    def hook(exc_type, exc, tb):
        try:
            with open(_crash_log_path(), "a", encoding="utf-8") as fh:
                fh.write("".join(traceback.format_exception(exc_type, exc, tb)))
        except OSError:
            pass

    sys.excepthook = hook


def main() -> int:
    _install_crash_log()
    app = QApplication(sys.argv)
    # 固定应用名，确保持久化数据路径稳定（窗口标题另行设置）
    app.setOrganizationName("MyClock")
    app.setApplicationName("MyClock")

    if not _is_only_instance():
        # 已有实例在跑：直接把它的窗口叫出来，而不是只弹一句"已经在运行"
        from app.win32msg import post_show_window
        if not post_show_window("我的时钟"):
            QMessageBox.information(
                None,
                "我的时钟",
                "程序已经在运行了，但没找到它的窗口。\n"
                "请在任务管理器里结束 MyClockPortable.exe 后重新启动。",
            )
        return 0

    # 全局现代扁平化主题
    apply_theme(app)
    window = MainWindow()
    window.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
