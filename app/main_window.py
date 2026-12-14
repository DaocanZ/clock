"""主窗口：聚合任务清单页与计时页，并提供铃声设置菜单。"""
from __future__ import annotations

from PySide6.QtCore import Qt, QTimer
from PySide6.QtGui import QBrush, QColor, QIcon, QPainter, QPen, QPixmap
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
        self._tray: QSystemTrayIcon | None = None
        self._tray_notified = False
        # 关闭窗口时：True=最小化到托盘（默认），False=直接退出
        self._close_to_tray = True
        icon = self._make_clock_icon()
        self.setWindowIcon(icon)
        if QSystemTrayIcon.isSystemTrayAvailable():
            self._tray = QSystemTrayIcon(icon, self)
            self._tray.setToolTip("我的时钟")
            tray_menu = QMenu()
            act_main = tray_menu.addAction("打开主窗口")
            act_main.triggered.connect(self._exit_mini)
            act_mini = tray_menu.addAction("打开小窗")
            act_mini.triggered.connect(self._enter_mini)
            tray_menu.addSeparator()
            act_quit = tray_menu.addAction("退出")
            act_quit.triggered.connect(QApplication.quit)
            self._tray.setContextMenu(tray_menu)
            self._tray.activated.connect(self._on_tray_activated)
            self._tray.show()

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

        close_mode = settings.addAction("关闭窗口时最小化到托盘")
        close_mode.setCheckable(True)
        close_mode.setChecked(self._close_to_tray)
        close_mode.setToolTip("取消勾选后，点窗口右上角的关闭会直接退出程序")
        close_mode.toggled.connect(self._set_close_to_tray)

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
                "已最小化到系统托盘，可从托盘图标恢复。",
                QSystemTrayIcon.MessageIcon.Information,
                1800,
            )

    def _on_tray_activated(self, reason) -> None:
        if reason in (
            QSystemTrayIcon.ActivationReason.Trigger,
            QSystemTrayIcon.ActivationReason.DoubleClick,
        ):
            self._exit_mini()

    def _check_tray_health(self) -> None:
        if self._tray is not None and self._tray.isVisible():
            return
        self._close_to_tray = False
        QMessageBox.warning(
            self,
            "托盘图标不可用",
            "没能把图标放进系统托盘（可能被系统隐藏或通知区域异常）。\n\n"
            "为避免出现「进程还在跑却找不到窗口」的情况，现在点关闭按钮会直接退出程序。\n"
            "想恢复后台运行，可在「设置 → 关闭窗口时最小化到托盘」重新勾选。",
        )

    def _set_close_to_tray(self, enabled: bool) -> None:
        self._close_to_tray = bool(enabled)

    def closeEvent(self, event) -> None:
        # 没有托盘图标就别硬藏着——那样会变成"进程在跑但看不见"的幽灵程序
        if not self._close_to_tray or self._tray is None:
            self._manager.save()
            event.accept()
            QApplication.quit()
            return
        event.ignore()
        self._on_minimize_to_tray()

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