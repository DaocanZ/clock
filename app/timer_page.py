"""计时页：选择一个任务，设置时长并启动醒目的倒计时。"""
from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtWidgets import (
    QComboBox,
    QFrame,
    QHBoxLayout,
    QLabel,
    QProgressBar,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

from .task import Task, TaskManager, format_ms

_COUNTDOWN_COLOR = "#2f6bdf"     # 计时中 / 待开始：主色蓝
_COUNTDOWN_COLOR_END = "#d1242f"  # 已结束：红


class TimerPage(QWidget):
    """大屏倒计时视图。选中任务 + 设定时长后开始，结束时由主窗口统一弹出闹钟提醒。"""

    def __init__(self, manager: TaskManager, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._manager = manager
        self._selected_id: str | None = None
        self._suppress = False

        root = QVBoxLayout(self)
        root.setContentsMargins(24, 20, 24, 20)
        root.setSpacing(12)

        title = QLabel("计时")
        title.setObjectName("pageTitle")
        root.addWidget(title)

        # 选择任务行
        picker = QHBoxLayout()
        picker.setSpacing(8)
        picker.addWidget(QLabel("任务："))
        self._combo = QComboBox()
        self._combo.setMinimumWidth(200)
        self._combo.currentIndexChanged.connect(self._on_selection_changed)
        picker.addWidget(self._combo, 1)

        # 时长控件直接绑定任务 round_seconds，和任务清单页同步
        picker.addWidget(QLabel("时长："))
        self._min_spin = QSpinBox()
        self._min_spin.setRange(0, 999)
        self._min_spin.setSuffix(" 分")
        self._min_spin.setFixedWidth(84)
        self._min_spin.setAlignment(Qt.AlignRight)
        self._min_spin.valueChanged.connect(self._on_duration_editing)
        picker.addWidget(self._min_spin)
        self._sec_spin = QSpinBox()
        self._sec_spin.setRange(0, 59)
        self._sec_spin.setSuffix(" 秒")
        self._sec_spin.setFixedWidth(84)
        self._sec_spin.setAlignment(Qt.AlignRight)
        self._sec_spin.valueChanged.connect(self._on_duration_editing)
        picker.addWidget(self._sec_spin)

        # 预计完成总时间（分钟），与每轮倒计时相互独立
        picker.addWidget(QLabel("预计："))
        self._expected_spin = QSpinBox()
        self._expected_spin.setRange(0, 999)
        self._expected_spin.setSuffix(" 分")
        self._expected_spin.setFixedWidth(96)
        self._expected_spin.setAlignment(Qt.AlignRight)
        self._expected_spin.setToolTip("任务预计完成总时间，分多轮倒计时累计")
        self._expected_spin.valueChanged.connect(self._on_expected_editing)
        picker.addWidget(self._expected_spin)
        root.addLayout(picker)

        # 大屏倒计时卡片
        card = QFrame()
        card.setObjectName("timerCard")
        card_layout = QVBoxLayout(card)
        card_layout.setContentsMargins(24, 20, 24, 24)
        card_layout.setSpacing(6)

        card_layout.addStretch(1)
        self._task_label = QLabel("—")
        self._task_label.setAlignment(Qt.AlignCenter)
        self._task_label.setStyleSheet("QLabel { font-size: 17px; color: #57606a; }")
        card_layout.addWidget(self._task_label)

        self._countdown_label = QLabel("00:00")
        self._countdown_label.setAlignment(Qt.AlignCenter)
        self._countdown_label.setStyleSheet(
            "QLabel { font-size: 84px; font-weight: bold; font-family: Consolas;"
            f" color: {_COUNTDOWN_COLOR}; }}"
        )
        card_layout.addWidget(self._countdown_label)
        card_layout.addSpacing(14)

        # 计时进度条（随剩余时间推进）
        self._progress = QProgressBar()
        self._progress.setRange(0, 100)
        self._progress.setValue(0)
        self._progress.setTextVisible(False)
        self._progress.setFixedHeight(8)
        card_layout.addWidget(self._progress)
        card_layout.addStretch(1)
        root.addWidget(card, 1)

        # 控制按钮
        controls = QHBoxLayout()
        controls.addStretch(1)
        self._toggle_btn = QPushButton("开始")
        self._toggle_btn.setProperty("variant", "primary")
        self._toggle_btn.setMinimumSize(120, 46)
        self._toggle_btn.clicked.connect(self._on_toggle)
        controls.addWidget(self._toggle_btn)

        self._reset_btn = QPushButton("重置")
        self._reset_btn.setMinimumSize(96, 46)
        self._reset_btn.clicked.connect(self._on_reset)
        controls.addWidget(self._reset_btn)
        controls.addStretch(1)
        root.addLayout(controls)

        # 数据信号（倒计时结束的闹钟提醒由主窗口统一处理）
        manager.taskAdded.connect(self._reload_combo)
        manager.taskRemoved.connect(self._on_task_removed)
        manager.taskUpdated.connect(self._on_task_updated)

        self._reload_combo()

    # ---------- 事件 ----------
    def _reload_combo(self) -> None:
        current = self._combo.currentData()
        self._combo.blockSignals(True)
        self._combo.clear()
        for task in self._manager.tasks:
            self._combo.addItem(task.name, task.id)
        # 尽量保持原选择
        idx = self._combo.findData(current) if current else 0
        self._combo.setCurrentIndex(max(0, idx))
        self._combo.blockSignals(False)
        self._on_selection_changed()

    def _on_task_removed(self, task_id: str) -> None:
        if self._selected_id == task_id:
            self._selected_id = None
        self._reload_combo()

    def _on_selection_changed(self) -> None:
        self._selected_id = self._combo.currentData()
        task = self._selected()
        if task is None:
            self._task_label.setText("—")
            self._countdown_label.setText("00:00")
            self._progress.setValue(0)
            return
        self._task_label.setText(task.name)
        self._sync_duration_spins(task)
        self._render(task)

    def _on_task_updated(self, task: Task) -> None:
        if task.id == self._selected_id:
            self._task_label.setText(task.name)
            self._sync_duration_spins(task)
            self._render(task)

    def _selected(self) -> Task | None:
        if self._selected_id is None:
            return None
        return self._manager.get(self._selected_id)

    # ---------- 时长同步 ----------
    def _sync_duration_spins(self, task: Task | None) -> None:
        """把任务每轮时长与预计完成时间同步到本页控件（抑制回环）。运行中禁用。"""
        if task is None or task.running:
            self._min_spin.setEnabled(False)
            self._sec_spin.setEnabled(False)
            self._expected_spin.setEnabled(False)
            return
        self._min_spin.setEnabled(True)
        self._sec_spin.setEnabled(True)
        self._expected_spin.setEnabled(True)
        mins, secs = task.round_seconds // 60, task.round_seconds % 60
        expected_min = task.expected_seconds // 60
        self._suppress = True
        if self._min_spin.value() != mins:
            self._min_spin.setValue(mins)
        if self._sec_spin.value() != secs:
            self._sec_spin.setValue(secs)
        if self._expected_spin.value() != expected_min:
            self._expected_spin.setValue(expected_min)
        self._suppress = False

    def _on_duration_editing(self) -> None:
        if self._suppress:
            return
        task = self._selected()
        if task is None or task.running:
            return
        total = self._min_spin.value() * 60 + self._sec_spin.value()
        if total != task.round_seconds:
            self._manager.set_duration(task, total)

    def _on_expected_editing(self) -> None:
        if self._suppress:
            return
        task = self._selected()
        if task is None or task.running:
            return
        minutes = self._expected_spin.value()
        if minutes * 60 != task.expected_seconds:
            self._manager.set_expected(task, minutes)

    def _on_toggle(self) -> None:
        task = self._selected()
        if task is None:
            return
        if task.round_seconds <= 0:
            # 从当前输入应用时长（valueChanged 通常已同步，这里兜底）
            if not task.running:
                self._on_duration_editing()
            task = self._selected()
            if task is None or task.round_seconds <= 0:
                return
        if task.running:
            self._manager.pause(task)
        else:
            self._manager.start(task)

    def _on_reset(self) -> None:
        task = self._selected()
        if task is not None:
            self._manager.reset(task)

    def _render(self, task: Task) -> None:
        self._countdown_label.setText(format_ms(task.remaining_ms))

        # 进度：已完成比例（无时长或已重置为 0）
        total_ms = task.round_seconds * 1000
        if total_ms > 0:
            ratio = 1.0 - task.remaining_ms / total_ms
            self._progress.setValue(int(round(max(0.0, min(1.0, ratio)) * 100)))
        else:
            self._progress.setValue(0)

        # 结束后大字变红提示
        ended = task.round_seconds > 0 and task.remaining_ms <= 0
        color = _COUNTDOWN_COLOR_END if ended else _COUNTDOWN_COLOR
        self._countdown_label.setStyleSheet(
            "QLabel { font-size: 84px; font-weight: bold; font-family: Consolas;"
            f" color: {color}; }}"
        )

        if task.running:
            self._toggle_btn.setText("暂停")
        elif task.remaining_ms > 0:
            self._toggle_btn.setText("继续")
        else:
            self._toggle_btn.setText("开始")
