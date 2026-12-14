"""主窗口：聚合任务清单页与计时页，并提供铃声设置菜单。"""
from __future__ import annotations

import os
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
    QSystemTrayIcon,
    QTabWidget,
)

from .alert import TimerAlertDialog
from .mini_window import MiniClockWindow
from .win32msg import SHOW_WINDOW_MESSAGE, message_id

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
        try:
            from .diag import startup_report
            log = Path(QStandardPaths.writableLocation(QStandardPaths.AppDataLocation)) / "startup.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            with log.open("a", encoding="utf-8") as fh:
                fh.write(startup_report() + "\n")
        except Exception:
            pass
        self._tray: QSystemTrayIcon | None = None
        self._tray_notified = False
        # 托盘图标要求"本进程权限 >= 任务栏权限"，否则会被系统拒（UIPI）
        try:
            from .diag import integrity_of, rank, taskbar_integrity
            self._own_il = integrity_of(os.getpid())
            self._taskbar_il = taskbar_integrity()
            self._tray_ok = rank(self._own_il) >= rank(self._taskbar_il)
        except Exception:
            self._own_il = self._taskbar_il = "未知"
            self._tray_ok = True
        # 关闭窗口时的行为：tray=隐藏到系统托盘（用户偏好）；taskbar=最小化到任务栏；quit=直接退出
        self._close_action = "tray" if self._tray_ok else "taskbar"
        icon = self._make_clock_icon()
        self.setWindowIcon(icon)
        # 托盘用 Qt 自带实现：自写的 Win32 窗口回调在这台机器上会 0xC000041D 闪退，
        # 稳定性优先。菜单必须挂 parent，否则会被 Python 回收导致悬空指针。
        self._tray_menu = QMenu(self)
        act_main = self._tray_menu.addAction("打开主窗口")
        act_main.triggered.connect(self._exit_mini)
        act_mini = self._tray_menu.addAction("打开小窗")
        act_mini.triggered.connect(self._enter_mini)
        self._tray_menu.addSeparator()
        act_quit = self._tray_menu.addAction("退出")
        act_quit.triggered.connect(QApplication.quit)
        self._tray: QSystemTrayIcon | None = None
        if QSystemTrayIcon.isSystemTrayAvailable():
            self._tray = QSystemTrayIcon(icon, self)
            self._tray.setToolTip("我的时钟")
            self._tray.setContextMenu(self._tray_menu)
            self._tray.activated.connect(self._on_tray_activated)
            self._tray.show()
        if not self._tray_ok:
            self.statusBar().showMessage(
                f"程序权限 {self._own_il} < 任务栏权限 {self._taskbar_il}，"
                "系统不允许加托盘图标，已改为「关闭时最小化到任务栏」"
                "（用任务管理器重启资源管理器即可恢复托盘）", 25000)
        elif self._tray is None:
            self.statusBar().showMessage(
                "系统托盘不可用，已改为「关闭时最小化到任务栏」", 15000)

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
            ("tray", "隐藏到系统托盘", "窗口不占任务栏，图标在右下角"),
            ("taskbar", "最小化到任务栏", "窗口留在任务栏，随时能点回来"),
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
            self._tray.showMessage(
                "我的时钟",
                "已隐藏到系统托盘，可从托盘图标恢复。",
                QSystemTrayIcon.MessageIcon.Information,
                1800,
            )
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

    def nativeEvent(self, event_type, message):
        """收到"显示窗口"消息（第二个实例发来的）就把窗口弄回来。"""
        try:
            if SHOW_WINDOW_MESSAGE and message_id(message) == SHOW_WINDOW_MESSAGE:
                self._exit_mini()
                self.showNormal()
                self.raise_()
                self.activateWindow()
                return True, 0
        except Exception:
            pass
        return super().nativeEvent(event_type, message)

    def _on_tray_activated(self, reason=None) -> None:
        """点托盘图标：把窗口弄回来（菜单触发时不带 reason）。"""
        self._exit_mini()

    def _check_tray_health(self) -> None:
        """托盘图标没真正加上时，别让"关闭到托盘"变成一个看不见的陷阱。"""
        if self._tray is not None and self._tray.isVisible():
            return
        if self._close_action == "tray":
            self._close_action = "taskbar"
            self.statusBar().showMessage(
                "系统托盘图标没能显示，关闭窗口已改为「最小化到任务栏」。", 8000
            )

    def _set_close_action(self, value: str) -> None:
        if value == "tray" and not self._tray_ok:
            QMessageBox.warning(
                self,
                "现在用不了系统托盘",
                f"程序权限：{self._own_il}，任务栏权限：{self._taskbar_il}。\n\n"
                "Windows 要求程序的权限不低于任务栏，否则不允许创建托盘图标。\n\n"
                "修法：用任务管理器（普通权限打开）→ 找到「Windows 资源管理器」→ "
                "右键「重新启动」，任务栏会回到普通权限，托盘就能用了。",
            )
            return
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



    def closeEvent(self, event) -> None:
        action = self._close_action
        if action == "tray" and (self._tray is None or not self._tray_ok):
            action = "taskbar"      # 藏起来又没图标 = 看不见的进程，兜底成任务栏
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