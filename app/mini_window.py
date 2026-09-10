"""前置小窗：聚焦倒计时的大字显示，下方一行当前任务提醒。

主窗口与小窗互斥切换（微软时钟紧凑模式）：切到小窗时隐藏主窗口、显示始终置顶的小窗；
小窗内含"回到主窗口"按钮。小窗可自由缩放到很小，不承载完整任务清单。

小窗提供两处个性化设置（自动持久化）：
- 字体比例系数：在"随窗口大小自适应"的基础上整体调大/调小（A- / A+）。
- 任务文字颜色：可通过颜色选择器自定义，默认深蓝（更清晰）。
"""
from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtGui import QColor
from PySide6.QtWidgets import (
    QColorDialog,
    QHBoxLayout,
    QLabel,
    QLayout,
    QPushButton,
    QVBoxLayout,
    QWidget,
)

from .task import TaskManager, format_ms

# 每次点击字体比例按钮的步进
FONT_SCALE_STEP = 0.15


class MiniClockWindow(QWidget):
    def __init__(
        self,
        manager: TaskManager,
        on_expand: callable,
        on_minimize: callable | None = None,
        parent: QWidget | None = None,
    ) -> None:
        super().__init__(parent)
        self._manager = manager
        self._on_expand = on_expand
        self._on_minimize = on_minimize

        self.setObjectName("miniWindow")
        self.setWindowTitle("我的时钟 · 小窗")
        # 始终置顶；Qt.Tool 使任务栏不出现独立条目
        self.setWindowFlags(Qt.Window | Qt.WindowStaysOnTopHint | Qt.Tool)
        # 允许自由缩小到很小
        self.setMinimumSize(0, 0)
        self.resize(260, 175)

        layout = QVBoxLayout(self)
        layout.setContentsMargins(8, 4, 8, 6)
        layout.setSpacing(2)
        # 不依赖内容推导最小尺寸，实现任意缩放
        layout.setSizeConstraint(QLayout.SizeConstraint.SetNoConstraint)

        # 第一行：左上角为暂停/继续 + 重置，右上角回到主窗口
        header = QHBoxLayout()
        header.setSpacing(4)

        self._toggle_btn = QPushButton("开始")
        self._toggle_btn.setFixedSize(54, 26)
        self._toggle_btn.setToolTip("暂停 / 继续")
        self._toggle_btn.clicked.connect(self._on_toggle)
        header.addWidget(self._toggle_btn)

        self._reset_btn = QPushButton("↺")
        self._reset_btn.setFixedSize(42, 26)
        self._reset_btn.setToolTip("重置本轮倒计时")
        self._reset_btn.clicked.connect(self._on_reset)
        header.addWidget(self._reset_btn)

        header.addStretch(1)
        expand_btn = QPushButton("⌂ 回到主窗口")
        expand_btn.clicked.connect(self._expand)
        header.addWidget(expand_btn)
        layout.addLayout(header)

        # 第二行：字体比例 + 任务文字颜色
        controls = QHBoxLayout()
        controls.setSpacing(4)
        font_less = QPushButton("小")
        font_less.setMinimumWidth(44)
        font_less.setToolTip("调小字体")
        font_less.clicked.connect(lambda: self._change_font_scale(-FONT_SCALE_STEP))
        controls.addWidget(font_less)

        self._scale_label = QLabel("100%")
        self._scale_label.setStyleSheet("QLabel { font-size: 11px; color: #888; }")
        controls.addWidget(self._scale_label)

        font_more = QPushButton("大")
        font_more.setMinimumWidth(44)
        font_more.setToolTip("调大字体")
        font_more.clicked.connect(lambda: self._change_font_scale(FONT_SCALE_STEP))
        controls.addWidget(font_more)

        color_btn = QPushButton("颜色")
        color_btn.setMinimumWidth(52)
        color_btn.setToolTip("修改任务文字颜色")
        color_btn.clicked.connect(self._pick_color)
        controls.addWidget(color_btn)
        controls.addStretch(1)
        layout.addLayout(controls)

        # 大字倒计时（字体随窗口尺寸动态缩放，并叠加比例系数）
        self._time_label = QLabel("00:00")
        self._time_label.setAlignment(Qt.AlignCenter)
        layout.addWidget(self._time_label)

        # 下方一行：当前在做的任务提醒
        self._task_label = QLabel("暂无进行中任务")
        self._task_label.setAlignment(Qt.AlignCenter)
        layout.addWidget(self._task_label)

        # 数据联动
        manager.taskUpdated.connect(self._refresh)
        manager.timerFinished.connect(self._refresh)
        manager.taskAdded.connect(self._refresh)
        manager.taskRemoved.connect(self._refresh)
        self._apply_scaled_font()
        self._refresh()

    # ---------- 事件 ----------
    def _active_task(self):
        """返回当前要操作的任务：优先进行中（剩余时间最少），否则第一个暂停中的任务。"""
        running = [t for t in self._manager.tasks if t.running]
        if running:
            return min(running, key=lambda t: t.remaining_ms)
        # 暂停中仍有剩余时间的任务（未完成），用于"继续"
        paused = [
            t for t in self._manager.tasks
            if not t.completed and t.remaining_ms > 0
        ]
        return paused[0] if paused else None

    def _refresh(self, *_args) -> None:
        task = self._active_task()
        has = task is not None
        self._toggle_btn.setEnabled(has)
        self._reset_btn.setEnabled(has)
        if task is None:
            self._task_label.setText("暂无进行中任务")
            self._time_label.setText("00:00")
            self._toggle_btn.setText("开始")
            return
        self._task_label.setText(task.name)
        self._time_label.setText(format_ms(task.remaining_ms))
        if task.running:
            self._toggle_btn.setText("暂停")
        elif 0 < task.remaining_ms < task.round_seconds * 1000:
            self._toggle_btn.setText("继续")
        else:
            self._toggle_btn.setText("开始")

    def _on_toggle(self) -> None:
        task = self._active_task()
        if task is None:
            return
        if task.running:
            self._manager.pause(task)
        else:
            # remaining>0 表示继续；已归零则开始新一轮
            self._manager.start(task)

    def _on_reset(self) -> None:
        task = self._active_task()
        if task is not None:
            self._manager.reset(task)

    # ---------- 字体与颜色 ----------
    def _change_font_scale(self, delta: float) -> None:
        scale = self._manager.mini_font_scale + delta
        self._manager.set_mini_font_scale(scale)
        self._apply_scaled_font()

    def _pick_color(self) -> None:
        current = QColor(self._manager.mini_task_color)
        color = QColorDialog.getColor(current, self, "选择小窗任务文字颜色")
        if color.isValid():
            self._manager.set_mini_task_color(color.name())
            self._apply_scaled_font()

    def _apply_scaled_font(self) -> None:
        """窗口大小自适应 + 用户比例系数，叠加计算字号；任务行颜色可自定义。"""
        h = self.height()
        scale = self._manager.mini_font_scale
        time_size = max(13, min(130, int(h * 0.48 * scale)))
        self._time_label.setStyleSheet(
            f"QLabel {{ font-size: {time_size}px; font-weight: bold;"
            " font-family: Consolas; color: #2f6bdf; }"
        )
        task_size = max(10, min(24, int(h * 0.09 * scale)))
        task_color = self._manager.mini_task_color
        self._task_label.setStyleSheet(
            f"QLabel {{ font-size: {task_size}px; color: {task_color};"
            " font-weight: bold; }"
        )
        self._scale_label.setText(f"{int(round(scale * 100))}%")

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        self._apply_scaled_font()

    def _expand(self) -> None:
        self._on_expand()

    def closeEvent(self, event) -> None:
        # 关闭小窗：隐藏并最小化到系统托盘（若提供回调），而不是退出
        self.hide()
        if self._on_minimize is not None:
            self._on_minimize()
        event.ignore()