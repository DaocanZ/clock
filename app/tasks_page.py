"""任务清单页：每个任务对应一张带倒计时控件的卡片，新任务始终排在最上方。"""
from __future__ import annotations

from PySide6.QtCore import Qt, Signal
from PySide6.QtWidgets import (
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QListWidget,
    QListWidgetItem,
    QMessageBox,
    QPushButton,
    QSpinBox,
    QVBoxLayout,
    QWidget,
)

from .task import Task, TaskManager, format_ms

# 与全局主题（app/style.py）一致的语义色
_TIME_COLOR_IDLE = "#1f2328"      # 未开始：显示完整时长
_TIME_COLOR_RUNNING = "#2f6bdf"   # 进行中：主色蓝
_TIME_COLOR_PAUSED = "#b7791f"    # 已暂停：琥珀
_TIME_COLOR_ENDED = "#d1242f"     # 已结束：红
_TIME_COLOR_DONE = "#9aa5b1"      # 已完成：灰


def _set_variant(btn: QPushButton, variant: str) -> QPushButton:
    """给按钮打上样式变体标记（primary/success/danger），由全局 QSS 着色。"""
    btn.setProperty("variant", variant)
    return btn


class TaskItemWidget(QWidget):
    """单个任务的卡片：上行（名称 + 时长 + 剩余时间），下行（状态 + 控制按钮）。"""

    deleteRequested = Signal(str)  # task_id

    def __init__(self, task: Task, manager: TaskManager, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._task = task
        self._manager = manager
        self._suppress = False
        self._card_state: str = ""  # 当前卡片状态样式（""/running/done）
        self.setObjectName("taskRow")
        # 关键：QWidget 子类必须开启该属性，QSS 的背景与边框才会被绘制
        self.setAttribute(Qt.WidgetAttribute.WA_StyledBackground, True)

        outer = QVBoxLayout(self)
        outer.setContentsMargins(12, 10, 12, 10)
        outer.setSpacing(6)

        # 上行：任务名 + 时长设置 + 剩余时间
        top = QHBoxLayout()
        top.setSpacing(8)

        self._input = QLineEdit(task.name)
        self._input.setPlaceholderText("任务名称")
        self._input.editingFinished.connect(self._on_name_changed)
        top.addWidget(self._input, 1)

        # 时长设置：分 + 秒（直接绑定到任务的 round_seconds，改动即同步）
        self._min_spin = QSpinBox()
        self._min_spin.setRange(0, 999)
        self._min_spin.setSuffix(" 分")
        self._min_spin.setFixedWidth(84)
        self._min_spin.setAlignment(Qt.AlignRight)
        self._min_spin.setEnabled(not task.running)
        self._min_spin.valueChanged.connect(self._on_duration_editing)
        top.addWidget(self._min_spin)
        self._sec_spin = QSpinBox()
        self._sec_spin.setRange(0, 59)
        self._sec_spin.setSuffix(" 秒")
        self._sec_spin.setFixedWidth(84)
        self._sec_spin.setAlignment(Qt.AlignRight)
        self._sec_spin.setEnabled(not task.running)
        self._sec_spin.valueChanged.connect(self._on_duration_editing)
        top.addWidget(self._sec_spin)
        if task.round_seconds:
            self._min_spin.setValue(task.round_seconds // 60)
            self._sec_spin.setValue(task.round_seconds % 60)

        self._time_label = QLabel(format_ms(task.remaining_ms))
        self._time_label.setAlignment(Qt.AlignCenter)
        self._time_label.setFixedWidth(96)
        top.addWidget(self._time_label)
        outer.addLayout(top)

        # 下行：状态/实际用时 | 控制按钮
        bottom = QHBoxLayout()
        bottom.setSpacing(8)

        self._status_label = QLabel("")
        bottom.addWidget(self._status_label, 1)

        # 预计完成总时间（分钟），与每轮倒计时时长相互独立
        self._expected_spin = QSpinBox()
        self._expected_spin.setRange(0, 999)
        self._expected_spin.setPrefix("预计 ")
        self._expected_spin.setSuffix(" 分")
        self._expected_spin.setFixedWidth(126)
        self._expected_spin.setAlignment(Qt.AlignRight)
        self._expected_spin.setToolTip("任务预计完成总时间，可跨多轮倒计时累计对比")
        self._expected_spin.valueChanged.connect(self._on_expected_editing)
        bottom.addWidget(self._expected_spin)

        self._toggle_btn = _set_variant(QPushButton("开始"), "primary")
        self._toggle_btn.clicked.connect(self._on_toggle)
        bottom.addWidget(self._toggle_btn)

        self._reset_btn = QPushButton("重置")
        self._reset_btn.clicked.connect(lambda: self._manager.reset(self._task))
        bottom.addWidget(self._reset_btn)

        self._done_btn = _set_variant(QPushButton("完成"), "success")
        self._done_btn.clicked.connect(self._on_toggle_done)
        bottom.addWidget(self._done_btn)

        delete_btn = _set_variant(QPushButton("删除"), "danger")
        delete_btn.setToolTip("删除此任务")
        delete_btn.clicked.connect(lambda: self.deleteRequested.emit(self._task.id))
        bottom.addWidget(delete_btn)
        outer.addLayout(bottom)

        # 构造完成后立即渲染初始状态（否则按钮文字等首次信号触发才显示）
        self.refresh()

    def _on_toggle_done(self) -> None:
        becoming_done = not self._task.completed
        self._manager.mark_complete(self._task, becoming_done)
        if becoming_done:
            self._show_complete_stats(self._task)

    def _sync_duration_spins(self) -> None:
        """把任务的总时长同步到本行动 时 分 秒控件（抑制回环）。"""
        if self._task.running:
            return
        mins = self._task.round_seconds // 60
        secs = self._task.round_seconds % 60
        self._suppress = True
        if self._min_spin.value() != mins:
            self._min_spin.setValue(mins)
        if self._sec_spin.value() != secs:
            self._sec_spin.setValue(secs)
        self._suppress = False

    def _sync_expected_spin(self) -> None:
        """把任务预计完成时间同步到本行"预计"控件（抑制回环）。"""
        minutes = self._task.expected_seconds // 60
        self._suppress = True
        if self._expected_spin.value() != minutes:
            self._expected_spin.setValue(minutes)
        self._suppress = False

    def _on_expected_editing(self) -> None:
        if self._suppress or self._task.running:
            return
        minutes = self._expected_spin.value()
        if minutes * 60 != self._task.expected_seconds:
            self._manager.set_expected(self._task, minutes)

    @staticmethod
    def _show_complete_stats(task: Task) -> None:
        """完成任务时弹出的统计与鼓励对话框。"""
        expected = task.expected_seconds
        actual = task.worked_ms / 1000.0
        diff = int(actual - expected)  # 秒，正=超时，负=提前

        lines = [f"<b>任务：</b>{task.name}", ""]
        lines.append(f"本轮倒计时　{format_ms(task.round_seconds * 1000)}")
        lines.append(f"预计完成　　{format_ms(expected * 1000)}")
        lines.append(f"实际用时　　{format_ms(task.worked_ms)}")
        lines.append("")

        if expected <= 0:
            remark, color = f"实际用时 {format_ms(task.worked_ms)}，辛苦了！", "#2ea043"
        elif diff <= 0:
            remark, color = (
                f"在预计时间内完成（比预计少 {format_ms(-diff * 1000)}），效率很高，继续保持！",
                "#2ea043",
            )
        else:
            remark, color = (
                f"超出预计 {format_ms(diff * 1000)}，注意时间分配，下次做得更快一点！",
                "#e3a52e",
            )
        result_html = (
            "<h3 style='color:{};'>✅ 完成！</h3><p style='font-size:15px'>{}</p>"
        ).format(color, remark)
        msg = QMessageBox()
        msg.setWindowTitle("任务完成")
        msg.setIcon(QMessageBox.Icon.Information)
        msg.setTextFormat(Qt.TextFormat.RichText)
        msg.setText(result_html + "<br>" + "<br>".join(lines))
        msg.exec()

    def _on_duration_editing(self) -> None:
        if self._suppress or self._task.running:
            return
        total = self._min_spin.value() * 60 + self._sec_spin.value()
        if total != self._task.round_seconds:
            self._manager.set_duration(self._task, total)

    def refresh(self) -> None:
        """根据任务状态刷新显示。"""
        self._time_label.setText(format_ms(self._task.remaining_ms))
        running = self._task.running
        done = self._task.completed
        total_ms = self._task.round_seconds * 1000
        mid_paused = 0 < self._task.remaining_ms < total_ms
        ended = self._task.round_seconds > 0 and self._task.remaining_ms <= 0

        # 卡片状态：进行中绿色描边高亮、完成后灰化（切换时重设样式触发重绘）
        state = "done" if done else ("running" if running else "")
        if state != self._card_state:
            self._card_state = state
            self.setStyleSheet(self._card_style(state))

        # 名称样式：已完成加删除线
        font = self._input.font()
        font.setStrikeOut(done)
        self._input.setFont(font)

        # 剩余时间按状态着色
        if done:
            time_color = _TIME_COLOR_DONE
        elif running:
            time_color = _TIME_COLOR_RUNNING
        elif self._task.remaining_ms <= 0 < total_ms:
            time_color = _TIME_COLOR_ENDED
        elif 0 < self._task.remaining_ms < total_ms:
            time_color = _TIME_COLOR_PAUSED
        else:
            time_color = _TIME_COLOR_IDLE
        self._time_label.setStyleSheet(
            f"QLabel {{ font-size: 19px; font-weight: 700; font-family: Consolas;"
            f" color: {time_color}; }}"
        )

        # 按钮：已完成时禁用计时控件，按钮切换为"恢复"
        enable = not running and not done
        self._min_spin.setEnabled(enable)
        self._sec_spin.setEnabled(enable)
        self._expected_spin.setEnabled(enable)
        self._toggle_btn.setEnabled(not done)
        self._reset_btn.setEnabled(not done)
        self._done_btn.setText("恢复" if done else "完成")
        if not running and not done:
            self._sync_duration_spins()
            self._sync_expected_spin()

        worked = "实际 " + format_ms(self._task.worked_ms)
        if done:
            self._toggle_btn.setText("开始")
            self._status_label.setText(f"已完成 · {worked}")
            self._status_label.setStyleSheet("QLabel { color: #9aa5b1; font-weight: 600; }")
        elif running:
            self._toggle_btn.setText("暂停")
            self._status_label.setText(f"进行中 · {worked}")
            self._status_label.setStyleSheet("QLabel { color: #1f9d55; font-weight: 600; }")
        elif mid_paused:
            self._toggle_btn.setText("继续")
            self._status_label.setText(f"已暂停 · {worked}")
            self._status_label.setStyleSheet("QLabel { color: #b7791f; font-weight: 600; }")
        elif ended:
            self._toggle_btn.setText("开始")
            self._status_label.setText(f"已结束 · {worked}")
            self._status_label.setStyleSheet("QLabel { color: #d1242f; font-weight: 600; }")
        else:
            self._toggle_btn.setText("开始")
            self._status_label.setText("")

    @staticmethod
    def _card_style(state: str) -> str:
        """卡片三种状态的样式（空串时使用全局 QSS 的默认白卡样式）。"""
        if state == "running":
            return (
                "QWidget#taskRow { background: #f0f9f2;"
                " border: 2px solid #2ea043; border-radius: 10px; }"
            )
        if state == "done":
            return (
                "QWidget#taskRow { background: #f6f8fa;"
                " border: 1px solid #eceff3; border-radius: 10px; }"
                "QLineEdit { color: #8b949e; background: #f6f8fa; }"
            )
        return ""

    def _on_toggle(self) -> None:
        if self._task.running:
            self._manager.pause(self._task)
            return
        # 先确保已设置时长
        total = self._min_spin.value() * 60 + self._sec_spin.value()
        if total != self._task.round_seconds:
            self._manager.set_duration(self._task, total)
        self._manager.start(self._task)

    def _on_name_changed(self) -> None:
        name = self._input.text().strip()
        if not name:
            self._input.setText(self._task.name)
            return
        self._manager.set_name(self._task, name)


class TasksPage(QWidget):
    """展示任务清单；支持新增、删除，每个任务带独立倒计时闹钟。新任务插入最上方。"""

    def __init__(self, manager: TaskManager, parent: QWidget | None = None) -> None:
        super().__init__(parent)
        self._manager = manager
        self._rows: dict[str, TaskItemWidget] = {}

        root = QVBoxLayout(self)
        root.setContentsMargins(18, 16, 18, 14)
        root.setSpacing(10)

        title = QLabel("任务清单")
        title.setObjectName("pageTitle")
        root.addWidget(title)

        # 新增任务条
        add_row = QHBoxLayout()
        add_row.setSpacing(8)
        self._add_input = QLineEdit()
        self._add_input.setPlaceholderText("输入任务名称，回车快速添加（新任务排在最上方）…")
        self._add_input.returnPressed.connect(self._add_task)
        add_row.addWidget(self._add_input, 1)
        add_btn = _set_variant(QPushButton("＋ 添加任务"), "primary")
        add_btn.clicked.connect(self._add_task)
        add_row.addWidget(add_btn)
        root.addLayout(add_row)

        self._plist = QListWidget()
        self._plist.setSelectionMode(QListWidget.SelectionMode.NoSelection)
        self._plist.setSpacing(8)
        root.addWidget(self._plist, 1)

        hint = QLabel("提示：设置时长后点“开始”即可倒计时；倒计时结束会有闹钟提醒。")
        hint.setObjectName("pageHint")
        root.addWidget(hint)

        # 连接数据源信号：运行中新增的任务插入列表顶部
        manager.taskAdded.connect(self._on_task_added)
        manager.taskRemoved.connect(self._on_task_removed)
        manager.taskUpdated.connect(lambda _task: self._refresh_row(_task.id))

        # 初始载入按保存顺序（保存顺序即显示顺序，最新的在最上）
        for task in manager.tasks:
            self._create_row(task, at_top=False)

    def _add_task(self) -> None:
        name = self._add_input.text().strip()
        if not name:
            return
        self._manager.add_task(name)
        self._add_input.clear()
        self._add_input.setFocus()

    def _on_task_added(self, task: Task) -> None:
        self._create_row(task, at_top=True)

    def _create_row(self, task: Task, at_top: bool) -> None:
        item = QListWidgetItem()
        widget = TaskItemWidget(task, self._manager)
        widget.deleteRequested.connect(self._manager.remove_task)
        item.setSizeHint(widget.sizeHint())
        if at_top:
            self._plist.insertItem(0, item)
        else:
            self._plist.addItem(item)
        self._plist.setItemWidget(item, widget)
        self._rows[task.id] = widget

    def _on_task_removed(self, task_id: str) -> None:
        widget = self._rows.pop(task_id, None)
        if widget is None:
            return
        for i in range(self._plist.count()):
            if self._plist.itemWidget(self._plist.item(i)) is widget:
                self._plist.takeItem(i)
                break

    def _refresh_row(self, task_id: str) -> None:
        widget = self._rows.get(task_id)
        if widget is not None:
            widget.refresh()
