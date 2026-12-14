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


def main() -> int:
    app = QApplication(sys.argv)
    # 固定应用名，确保持久化数据路径稳定（窗口标题另行设置）
    app.setOrganizationName("MyClock")
    app.setApplicationName("MyClock")

    if not _is_only_instance():
        QMessageBox.information(
            None,
            "我的时钟",
            "程序已经在运行了。\n\n"
            "它常驻在系统托盘里（点关闭按钮只是最小化，不会退出）。\n"
            "双击托盘图标就能打开主窗口。",
        )
        return 0

    # 全局现代扁平化主题
    apply_theme(app)
    window = MainWindow()
    window.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
