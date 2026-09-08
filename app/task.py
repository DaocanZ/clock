"""任务数据模型与全局倒计时计时逻辑。"""
from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from PySide6.QtCore import QObject, QStandardPaths, QTimer, Signal

# 全局计时心跳间隔（毫秒）。越小显示越平滑。
TICK_MS = 200
# 新建任务的默认每轮倒计时时长（秒）= 10 分钟
DEFAULT_ROUND_SECONDS = 600
# 新建任务的默认预计完成时间（秒）= 20 分钟
DEFAULT_EXPECTED_SECONDS = 1200


@dataclass
class Task:
    """单个任务及其倒计时状态。

    倒计时（round_seconds/remaining_ms）与任务预计完成时间（expected_seconds）是
    两个独立概念：一轮倒计时只是"番茄钟"式的一轮，任务可以分多轮倒计时完成，
    实际用时（worked_ms）跨轮累计，用于与预计完成时间对比。
    """
    name: str = "未命名任务"
    round_seconds: int = 0              # 每轮倒计时总秒数
    remaining_ms: int = 0               # 当前轮剩余毫秒
    expected_seconds: int = DEFAULT_EXPECTED_SECONDS  # 任务预计完成总秒数
    running: bool = False               # 是否正在倒计时
    completed: bool = False             # 是否已完成
    worked_ms: int = 0                  # 实际用时累计（跨轮累加，不随重置清零）
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:8])
    end_monotonic: float = 0.0          # 倒计时到达的单调时钟（仅在 running 时有意义）

    def remember_end(self) -> None:
        """开始/继续倒计时时记录结束时刻。"""
        self.end_monotonic = time.monotonic() + self.remaining_ms / 1000.0


class TaskManager(QObject):
    """管理任务列表，并用单个心跳计时器驱动所有进行中的倒计时。"""

    taskAdded = Signal(object)          # 参数：Task
    taskRemoved = Signal(str)           # 参数：task_id
    taskUpdated = Signal(object)        # 参数：Task（name/时长/剩余被修改）
    timerFinished = Signal(object)      # 参数：Task（倒计时归零）

    def __init__(self, parent: QObject | None = None) -> None:
        super().__init__(parent)
        self._tasks: list[Task] = []
        self.ringtone_path: str = ""
        # 小窗字体比例系数（1.0=默认，>1 更大，<1 更小）
        self.mini_font_scale: float = 1.0
        # 小窗任务文字颜色（默认深蓝，比灰色清晰）
        self.mini_task_color: str = "#1f6feb"
        self._file = self._data_file()
        self._tick = QTimer(self)
        self._tick.setInterval(TICK_MS)
        self._tick.timeout.connect(self._on_tick)
        self.load()

    @staticmethod
    def _data_file() -> Path:
        """返回持久化数据文件路径。"""
        base = QStandardPaths.writableLocation(QStandardPaths.AppDataLocation)
        folder = Path(base)
        folder.mkdir(parents=True, exist_ok=True)
        return folder / "my_clock_data.json"

    # ---------- 持久化 ----------
    def load(self) -> None:
        """从本地文件恢复任务清单与铃声设置。"""
        if not self._file.exists():
            return
        try:
            data = json.loads(self._file.read_text(encoding="utf-8"))
            for item in data.get("tasks", []):
                task = Task(name=str(item.get("name", "未命名任务")))
                # 兼容旧数据键名 total_seconds
                task.round_seconds = int(item.get("round_seconds", item.get("total_seconds", 0)))
                task.remaining_ms = task.round_seconds * 1000
                task.expected_seconds = int(item.get("expected_seconds", DEFAULT_EXPECTED_SECONDS))
                task.completed = bool(item.get("completed", False))
                task.worked_ms = int(item.get("worked_ms", 0))
                self._tasks.append(task)
            self.ringtone_path = str(data.get("ringtone", ""))
            self.mini_font_scale = float(data.get("mini_font_scale", 1.0))
            self.mini_task_color = str(data.get("mini_task_color", "#1f6feb"))
        except (json.JSONDecodeError, OSError, ValueError):
            # 数据损坏时忽略，保留空清单
            pass

    def save(self) -> None:
        try:
            data = {
                "tasks": [
                    {
                        "name": t.name,
                        "round_seconds": t.round_seconds,
                        "expected_seconds": t.expected_seconds,
                        "completed": t.completed,
                        "worked_ms": t.worked_ms,
                    }
                    for t in self._tasks
                ],
                "ringtone": self.ringtone_path,
                "mini_font_scale": self.mini_font_scale,
                "mini_task_color": self.mini_task_color,
            }
            self._file.write_text(
                json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError:
            pass

    def set_ringtone(self, path: str | None) -> None:
        self.ringtone_path = path or ""
        self.save()

    def set_mini_font_scale(self, scale: float) -> None:
        """设置小窗字体比例系数。"""
        self.mini_font_scale = round(max(0.4, min(2.5, float(scale))), 2)
        self.save()

    def set_mini_task_color(self, color: str) -> None:
        """设置小窗任务文字颜色（如 '#1f6feb'）。"""
        self.mini_task_color = color
        self.save()

    # ---------- 任务管理 ----------
    def add_task(self, name: str) -> Task:
        task = Task(name=name)
        # 新任务默认每轮倒计时 10 分钟；预计完成时间默认 20 分钟（dataclass 默认值）
        self.set_duration(task, DEFAULT_ROUND_SECONDS)
        # 新任务插入最上方：列表顺序即显示顺序（持久化顺序一致）
        self._tasks.insert(0, task)
        self.taskAdded.emit(task)
        self.save()
        return task

    def mark_complete(self, task: Task, completed: bool) -> None:
        """标记任务完成/取消完成。标记完成时暂停正在进行的倒计时。"""
        task.completed = bool(completed)
        if task.completed and task.running:
            self.pause(task)
        self.taskUpdated.emit(task)
        self.save()

    def remove_task(self, task_id: str) -> None:
        task = next((t for t in self._tasks if t.id == task_id), None)
        if task is None:
            return
        self._tasks.remove(task)
        self.taskRemoved.emit(task_id)
        self.save()

    def get(self, task_id: str) -> Task | None:
        return next((t for t in self._tasks if t.id == task_id), None)

    @property
    def tasks(self) -> list[Task]:
        return self._tasks

    # ---------- 计时控制 ----------
    def set_duration(self, task: Task, round_seconds: int) -> None:
        """设置（未运行任务的）每轮倒计时时长，并重置当前轮剩余时间。"""
        round_seconds = max(0, int(round_seconds))
        task.round_seconds = round_seconds
        task.remaining_ms = round_seconds * 1000
        task.running = False
        self.taskUpdated.emit(task)
        self.save()

    def set_expected(self, task: Task, minutes: int) -> None:
        """设置任务预计完成时间（分钟），与每轮倒计时时长相互独立。"""
        minutes = max(0, int(minutes))
        task.expected_seconds = minutes * 60
        self.taskUpdated.emit(task)
        self.save()

    def set_name(self, task: Task, name: str) -> None:
        task.name = name
        self.taskUpdated.emit(task)
        self.save()

    def start(self, task: Task) -> None:
        # 对已完成的任务重新开始视为继续（取消完成状态）
        if task.completed:
            task.completed = False
        if task.remaining_ms <= 0:
            task.remaining_ms = task.round_seconds * 1000
        task.remember_end()
        task.running = True
        if not self._tick.isActive():
            self._tick.start()
        self.taskUpdated.emit(task)

    def pause(self, task: Task) -> None:
        if task.running:
            task.remaining_ms = max(0, int((task.end_monotonic - time.monotonic()) * 1000))
        task.running = False
        self._maybe_stop_ticker()
        self.taskUpdated.emit(task)

    def reset(self, task: Task) -> None:
        task.running = False
        task.remaining_ms = task.round_seconds * 1000
        self._maybe_stop_ticker()
        self.taskUpdated.emit(task)

    def _maybe_stop_ticker(self) -> None:
        if not any(t.running for t in self._tasks):
            self._tick.stop()

    def _on_tick(self) -> None:
        now = time.monotonic()
        for task in self._tasks:
            if not task.running:
                continue
            remaining = (task.end_monotonic - now) * 1000
            # 实际用时累计：只累加倒计时真实流逝的时间
            delta = task.remaining_ms - remaining
            if delta > 0:
                task.worked_ms += int(delta)
            if remaining <= 0:
                task.remaining_ms = 0
                task.running = False
                self.taskUpdated.emit(task)
                self.timerFinished.emit(task)
            else:
                task.remaining_ms = int(remaining)
                self.taskUpdated.emit(task)
        self._maybe_stop_ticker()


def format_ms(ms: int) -> str:
    """把毫秒格式化为 HH:MM:SS 或 MM:SS。"""
    ms = max(0, int(ms))
    total = int(ms / 1000)
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"