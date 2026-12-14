"""主窗口：聚合任务清单页与计时页，并提供铃声设置菜单。"""
from __future__ import annotations

import sys
from pathlib import Path

from PySide6.QtCore import QStandardPaths, Qt, QTimer
from PySide6.QtGui import QAction, QActionGroup, QBrush, QColor, QIcon, QPainter, QPen, QPixmap
from PySide6.QtWidgets import (
    QApplication,
    QFileDialog,
    QLayout,
    QMainWindow,
    QMenu,
    QMenuBar,
    QMessageBox,
    QTabWidget,
)

from .alert import TimerAlertDialog
from .mini_window import MiniClockWindow
from .tray_icon import TrayIcon, integrity_level, startup_report
from .task import Task, TaskManager
from .tasks_page import TasksPage
from .timer_page import TimerPage

AUDIO_FILTER = "音频文件 (*.wav *.mp3 *.ogg *.flac *.m4a);;所有文件 (*)"

# 允许窗口自由缩放的最小尺寸（接近零）
MIN_WINDOW_SIZE = (0, 0)


class MainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("我的时钟")
        self.resize(760, 560)
        # 取消最小尺寸限制：允许自由拉伸到很小
        self.setMinimumSize(MIN_WINDOW_SIZE[0], MIN_WINDOW_SIZE[1])

        self._manager = TaskManager(self)
        # 退出前再落一次盘（托盘"退出"、系统关机、Ctrl+C 都会走到这里）
        app = QApplication.instance()
        if app is not None:
            app.aboutToQuit.connect(self._manager.save)
        # 任何任务倒计时结束都弹出闹钟提醒
        self._manager.timerFinished.connect(self._on_timer_finished)
        self._mini: MiniClockWindow | None = None
        self._tray: TrayIcon | None = None
        self._tray_notified = False
        # 关闭窗口时的行为：taskbar=最小化到任务栏（默认，一定找得到）
        #                       tray=隐藏到系统托盘；quit=直接退出
        self._close_action = "taskbar"
        icon = self._make_clock_icon()
        self.setWindowIcon(icon)
        # 自己调 Shell_NotifyIcon 建托盘：失败会返回错误码并写日志，
        # 不像 QSystemTrayIcon 只给一个 isVisible() 布尔值
        self._tray_menu = QMenu(self)          # 挂在窗口上，避免被回收
        act_main = self._tray_menu.addAction("打开主窗口")
        act_main.triggered.connect(self._exit_mini)
        act_mini = self._tray_menu.addAction("打开小窗")
        act_mini.triggered.connect(self._enter_mini)
        self._tray_menu.addSeparator()
        act_quit = self._tray_menu.addAction("退出")
        act_quit.triggered.connect(QApplication.quit)
        tray_log = self._pick_tray_log()
        try:
            with tray_log.open("a", encoding="utf-8") as fh:
                fh.write(startup_report() + "\n")
        except OSError:
            pass
        # 托盘再重要也不能拖垮主程序：任何异常都降级为"没有托盘"
        self._tray: TrayIcon | None = None
        try:
            self._tray = TrayIcon(
                icon.pixmap(64, 64), "我的时钟", self._tray_menu, self._on_tray_activated, tray_log
            )
        except Exception as exc:
            self._tray = None
            try:
                with tray_log.open("a", encoding="utf-8") as fh:
                    fh.write(f"创建托盘对象失败: {exc!r}\n")
            except OSError:
                pass
        if self._tray is not None and not self._tray.add():
            error = self._tray.last_error
            self._tray = None
            level = integrity_level()
            if level == "Low":
                # 从 IDE / 沙箱 / 脚本里启动会出现这种：Windows 不允许低权限进程加托盘图标
                self.statusBar().showMessage(
                    "以低权限运行，系统禁止创建托盘图标；请从文件资源管理器双击 exe 启动"
                    "（已改为「关闭时最小化到任务栏」）", 20000)
            else:
                self.statusBar().showMessage(
                    f"托盘图标添加失败（错误码 {error}），已改为「关闭时最小化到任务栏」", 15000)

        self._tabs = QTabWidget()
        self._tabs.addTab(TasksPage(self._manager), "任务清单")
        self._timer_page = TimerPage(self._manager)
        self._tabs.addTab(self._timer_page, "计时")
        self.setCentralWidget(self._tabs)
        # 取消最小尺寸限制：布局不强制派生最小尺寸，允许任意缩小
        self.centralWidget().setMinimumSize(MIN_WINDOW_SIZE[0], MIN_WINDOW_SIZE[1])
        if self.layout() is not None:
            self.layout().setSizeConstraint(QLayout.SizeConstraint.SetNoConstraint)
        self._build_toolbar()
        self._build_menu(self.menuBar())
        # 启动 2.5 秒后体检：托盘图标没真正加上就取消"关闭到托盘"，
        # 免得出现"进程在跑、却找不到图标"的幽灵程序
        QTimer.singleShot(2500, self._check_tray_health)

    def _build_toolbar(self) -> None:
        """顶部工具条：提供醒目的"切换小窗"按钮（模仿微软时钟紧凑模式）。"""
        tb = self.addToolBar("视图")
        tb.setMovable(False)
        tb.setFloatable(False)
        toggle = tb.addAction("⤢ 切换小窗")
        toggle.setToolTip("切换到始终置顶的小窗，小窗内可再回到主窗口")
        toggle.triggered.connect(self._toggle_mini)

    def _build_menu(self, menubar: QMenuBar) -> None:
        settings = menubar.addMenu("设置")

        choose = settings.addAction("选择闹钟铃声…")
        choose.triggered.connect(self._choose_ringtone)

        ringtone = settings.addAction("恢复默认铃声")
        ringtone.triggered.connect(self._clear_ringtone)

        settings.addSeparator()

        mini = settings.addAction("切换小窗模式")
        mini.triggered.connect(self._toggle_mini)

        settings.addSeparator()

        info = settings.addAction("关于")
        info.triggered.connect(self._show_about)

        settings.addSeparator()

        close_menu = settings.addMenu("关闭窗口时")
        close_group = QActionGroup(self)
        close_group.setExclusive(True)
        for value, label, tip in (
            ("taskbar", "最小化到任务栏", "窗口留在任务栏，随时能点回来（默认）"),
            ("tray", "隐藏到系统托盘", "窗口不占任务栏；图标在右下角「隐藏的图标 ^」里"),
            ("quit", "直接退出程序", "关闭即退出，正在跑的倒计时会停止"),
        ):
            act = QAction(label, self)
            act.setCheckable(True)
            act.setChecked(value == self._close_action)
            act.setToolTip(tip)
            act.triggered.connect(lambda _=False, v=value: self._set_close_action(v))
            close_group.addAction(act)
            close_menu.addAction(act)

        quit_action = settings.addAction("退出程序")
        quit_action.setToolTip("点窗口右上角关闭只是最小化到托盘，真正退出用这里")
        quit_action.triggered.connect(QApplication.quit)

    def _choose_ringtone(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self, "选择闹钟铃声", "", AUDIO_FILTER
        )
        if not path:
            return
        self._manager.set_ringtone(path)
        QMessageBox.information(
            self,
            "铃声已设置",
            "铃声已保存。倒计时结束时将播放该音频。",
        )

    def _clear_ringtone(self) -> None:
        self._manager.set_ringtone("")
        QMessageBox.information(self, "铃声已恢复", "已恢复为默认系统提示音。")

    def _show_about(self) -> None:
        QMessageBox.about(
            self,
            "关于 我的时钟",
            "我的时钟 —— 任务清单 + 倒计时闹钟\n\n"
            "每个任务可设置倒计时，结束时弹出提醒并播放铃声。\n\n"
            "数据自动保存在本机，重启应用不丢失。",
        )

    def _toggle_mini(self) -> None:
        """在主窗口与小窗之间互斥切换（两者不同时出现）。"""
        if self._mini is not None and self._mini.isVisible():
            self._exit_mini()
        else:
            self._enter_mini()

    def _enter_mini(self) -> None:
        if self._mini is None:
            self._mini = MiniClockWindow(
                self._manager, self._exit_mini, on_minimize=self._on_minimize_to_tray
            )
        # 隐藏主窗口，显示始终置顶小窗
        self.hide()
        self._mini.show()
        self._mini.raise_()

    def _exit_mini(self) -> None:
        # 隐藏小窗，切回主窗口
        if self._mini is not None:
            self._mini.hide()
        self.showNormal()
        self.raise_()
        self.activateWindow()

    def _on_minimize_to_tray(self) -> None:
        """最小化到系统托盘（右下角后台驻留）。仅首次提示。"""
        if self._mini is not None:
            self._mini.hide()
        self.hide()
        if self._tray is not None and not self._tray_notified:
            self._tray_notified = True
            self._tray.show_message("我的时钟", "已隐藏到系统托盘，可从托盘图标恢复。")
            # 托盘图标在 Win10 默认被收进「隐藏的图标 ^」，不说清楚就等于凭空消失
            QMessageBox.information(
                self,
                "已隐藏到系统托盘",
                "程序仍在后台运行，倒计时没有停。\n\n"
                "托盘图标在右下角的「隐藏的图标 ^」里（点一下 ^ 展开）。\n"
                "想让它常驻右下角：把里面的时钟图标拖到任务栏；\n"
                "或 设置 → 个性化 → 任务栏 → 选择哪些图标显示在任务栏上 → 打开「我的时钟」。\n\n"
                "不想用托盘：设置 → 关闭窗口时 → 最小化到任务栏。",
            )

    def _on_tray_activated(self) -> None:
        """点托盘图标 / 菜单「打开主窗口」：把窗口弄回来。"""
        self._exit_mini()

    def _check_tray_health(self) -> None:
        """托盘图标没真正加上时，别让"关闭到托盘"变成一个看不见的陷阱。"""
        if self._tray is not None and self._tray.is_visible():
            return
        if self._close_action == "tray":
            self._close_action = "taskbar"
            self.statusBar().showMessage(
                "系统托盘图标没能显示，关闭窗口已改为「最小化到任务栏」。", 8000
            )

    def _set_close_action(self, value: str) -> None:
        if value == "tray" and self._tray is None:
            QMessageBox.warning(
                self,
                "托盘不可用",
                "系统拒绝了托盘图标的注册（Shell_NotifyIcon 返回失败），\n"
                "所以没法隐藏到托盘。\n\n"
                "详细信息见程序目录下的 tray.log。\n"
                "先按「最小化到任务栏」用着就行。",
            )
            return
        self._close_action = value

    @staticmethod
    def _pick_tray_log() -> Path:
        """日志优先放在 exe 旁边（AppData 在个别机器上写不进去）。"""
        candidates = []
        if getattr(sys, "frozen", False):
            candidates.append(Path(sys.executable).resolve().parent)
        candidates.append(Path(QStandardPaths.writableLocation(QStandardPaths.AppDataLocation)))
        for folder in candidates:
            try:
                folder.mkdir(parents=True, exist_ok=True)
                probe = folder / ".tray_write_test"
                probe.write_text("x", encoding="utf-8")
                probe.unlink()
                return folder / "tray.log"
            except OSError:
                continue
        return Path("tray.log")

    def closeEvent(self, event) -> None:
        action = self._close_action
        if action == "tray" and self._tray is None:
            action = "taskbar"      # 没有托盘就别藏，否则就是"看不见的进程"
        if action == "quit":
            self._manager.save()
            event.accept()
            QApplication.quit()
            return
        event.ignore()
        if action == "tray":
            self._on_minimize_to_tray()
        else:
            self.showMinimized()

    @staticmethod
    def _make_clock_icon(size: int = 64) -> QIcon:
        """生成一个简易时钟图标，用于窗口与托盘。"""
        pm = QPixmap(size, size)
        pm.fill(Qt.GlobalColor.transparent)
        painter = QPainter(pm)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        painter.setBrush(QBrush(QColor("#2f6bdf")))
        painter.setPen(QPen(QColor("#1f4fa0"), size * 0.04))
        painter.drawEllipse(3, 3, size - 6, size - 6)
        painter.setPen(
            QPen(QColor("white"), size * 0.08, Qt.PenStyle.SolidLine, Qt.PenCapStyle.RoundCap)
        )
        c = size / 2
        painter.drawLine(c, c, c, size * 0.30)        # 时针位置 12 点
        painter.drawLine(c, c, size * 0.72, c)        # 分针位置 3 点
        painter.end()
        return QIcon(pm)

    def _on_timer_finished(self, task: Task) -> None:
        TimerAlertDialog(task.name, self, self._manager.ringtone_path).exec()
        # 用户点"确定"后：切回主窗口并定位到"计时"页，自然进入下一个倒计时
        if self._mini is not None and self._mini.isVisible():
            self._exit_mini()
        else:
            self.showNormal()
            self.raise_()
            self.activateWindow()
        self._tabs.setCurrentWidget(self._timer_page)