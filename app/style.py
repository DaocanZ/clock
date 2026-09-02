"""全局界面主题：统一的现代扁平化 QSS 样式。

在 main.py 中调用 apply_theme(app) 一次性应用到整个应用。
各控件可通过 objectName / 动态属性参与样式选择：
- QWidget#taskRow            任务卡片行（[rowState="running"/"done"] 切换高亮）
- QFrame#timerCard           计时页大数字卡片
- QLabel#pageTitle/pageHint  页面标题 / 底部提示
- QPushButton[variant=...]   按钮变体：primary / success / danger
"""
from __future__ import annotations

from PySide6.QtWidgets import QApplication

# 主色板（与各页面内嵌颜色保持一致）
ACCENT = "#2f6bdf"        # 主色（蓝）
SUCCESS = "#2ea043"       # 成功 / 进行中（绿）
DANGER = "#d1242f"        # 危险 / 已结束（红）
WARNING = "#b7791f"       # 暂停 / 注意（琥珀）
MUTED = "#8b949e"         # 弱化文字

_QSS = """
/* ---------- 全局 ---------- */
QWidget {
    font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
    font-size: 13px;
    color: #1f2328;
}
QMainWindow, QDialog { background: #f5f7fb; }
QDialog#alertDialog { background: #ffffff; }
QWidget#miniWindow { background: #f5f7fb; }
QLabel#pageTitle { font-size: 20px; font-weight: 700; }
QLabel#pageHint { font-size: 12px; color: #8b949e; }
QToolTip {
    background: #24292f; color: #ffffff; border: none;
    padding: 5px 9px; border-radius: 6px;
}

/* ---------- 输入控件 ---------- */
QLineEdit {
    background: #ffffff; border: 1px solid #d4dbe5; border-radius: 8px;
    padding: 7px 11px; selection-background-color: #cdddf8;
}
QLineEdit:hover { border-color: #b9c4d2; }
QLineEdit:focus { border: 1px solid #2f6bdf; }
QLineEdit:disabled { background: #f1f3f7; color: #9aa5b1; }

QSpinBox {
    background: #ffffff; border: 1px solid #d4dbe5; border-radius: 8px;
    padding: 5px 8px;
}
QSpinBox:hover { border-color: #b9c4d2; }
QSpinBox:focus { border: 1px solid #2f6bdf; }
QSpinBox:disabled { background: #f1f3f7; color: #9aa5b1; }
QSpinBox::up-button, QSpinBox::down-button {
    width: 16px; border: none; background: transparent; border-radius: 4px;
}
QSpinBox::up-button:hover, QSpinBox::down-button:hover { background: #e6ecf5; }
QSpinBox::up-arrow {
    width: 0; height: 0;
    border-left: 4px solid transparent; border-right: 4px solid transparent;
    border-bottom: 5px solid #57606a;
}
QSpinBox::down-arrow {
    width: 0; height: 0;
    border-left: 4px solid transparent; border-right: 4px solid transparent;
    border-top: 5px solid #57606a;
}

QComboBox {
    background: #ffffff; border: 1px solid #d4dbe5; border-radius: 8px;
    padding: 7px 12px;
}
QComboBox:hover { border-color: #b9c4d2; }
QComboBox:focus { border: 1px solid #2f6bdf; }
QComboBox:disabled { background: #f1f3f7; color: #9aa5b1; }
QComboBox::drop-down { border: none; width: 24px; }
QComboBox::down-arrow {
    width: 0; height: 0;
    border-left: 5px solid transparent; border-right: 5px solid transparent;
    border-top: 6px solid #57606a;
}
QComboBox QAbstractItemView {
    background: #ffffff; border: 1px solid #e4e9f2; border-radius: 8px;
    padding: 4px; outline: none;
    selection-background-color: #e8f0fe; selection-color: #1f2328;
}

/* ---------- 按钮 ---------- */
QPushButton {
    background: #ffffff; border: 1px solid #d4dbe5; border-radius: 8px;
    padding: 6px 14px; color: #1f2328; font-weight: 500;
}
QPushButton:hover { background: #f0f4f9; border-color: #b9c4d2; }
QPushButton:pressed { background: #e4ebf4; }
QPushButton:disabled { background: #f4f6f9; color: #a5aeb8; border-color: #e6eaf0; }

QPushButton[variant="primary"] {
    background: #2f6bdf; border: 1px solid #2f6bdf; color: #ffffff; font-weight: 600;
}
QPushButton[variant="primary"]:hover { background: #2a5fc8; }
QPushButton[variant="primary"]:pressed { background: #2351ad; }
QPushButton[variant="primary"]:disabled {
    background: #a9c2ec; border-color: #a9c2ec; color: #f2f6fd;
}

QPushButton[variant="success"] {
    background: #2ea043; border: 1px solid #2ea043; color: #ffffff; font-weight: 600;
}
QPushButton[variant="success"]:hover { background: #288e3b; }
QPushButton[variant="success"]:pressed { background: #227a33; }
QPushButton[variant="success"]:disabled {
    background: #a4d2ae; border-color: #a4d2ae; color: #f4faf5;
}

QPushButton[variant="danger"] {
    background: #ffffff; border: 1px solid #efc7cb; color: #d1242f; font-weight: 500;
}
QPushButton[variant="danger"]:hover { background: #fdeef0; border-color: #e5a3aa; }
QPushButton[variant="danger"]:pressed { background: #f7dcdf; }

/* ---------- 任务卡片行 ---------- */
/* 默认白卡；进行中/完成态由 TaskItemWidget 切换样式表覆盖（tasks_page.py） */
QWidget#taskRow {
    background: #ffffff; border: 1px solid #e4e9f2; border-radius: 10px;
}

/* ---------- 列表 ---------- */
QListWidget { background: transparent; border: none; outline: none; }
QListWidget::item { background: transparent; }

/* ---------- 标签页 ---------- */
QTabWidget::pane { border: none; background: transparent; }
QTabBar { background: transparent; }
QTabBar::tab {
    background: #e8edf5; color: #57606a; padding: 7px 20px;
    margin: 8px 6px 4px 0; border-radius: 8px;
    font-size: 14px; font-weight: 500;
}
QTabBar::tab:selected {
    background: #ffffff; color: #1f2328; font-weight: 600;
    border: 1px solid #e4e9f2;
}
QTabBar::tab:hover:!selected { background: #dde4ef; }

/* ---------- 工具栏 / 菜单 ---------- */
QToolBar { background: transparent; border: none; padding: 3px 8px; spacing: 4px; }
QToolButton {
    background: transparent; border: 1px solid transparent;
    border-radius: 8px; padding: 5px 12px;
}
QToolButton:hover { background: #e9eef6; border-color: #d8e0eb; }
QToolButton:pressed { background: #dde5f0; }

QMenuBar { background: transparent; padding: 2px 6px; }
QMenuBar::item {
    background: transparent; border-radius: 6px; padding: 5px 12px; margin: 1px 2px;
}
QMenuBar::item:selected { background: #e9eef6; }
QMenu {
    background: #ffffff; border: 1px solid #e4e9f2; border-radius: 10px; padding: 6px;
}
QMenu::item {
    background: transparent; padding: 7px 28px 7px 14px; border-radius: 6px;
}
QMenu::item:selected { background: #e8f0fe; }
QMenu::item:disabled { color: #a5aeb8; }
QMenu::separator { height: 1px; background: #e9edf3; margin: 5px 8px; }

/* ---------- 滚动条 ---------- */
QScrollBar:vertical { background: transparent; width: 10px; margin: 2px; }
QScrollBar::handle:vertical { background: #cbd4e0; border-radius: 5px; min-height: 30px; }
QScrollBar::handle:vertical:hover { background: #aeb9c8; }
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical { height: 0; }
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical { background: transparent; }
QScrollBar:horizontal { background: transparent; height: 10px; margin: 2px; }
QScrollBar::handle:horizontal { background: #cbd4e0; border-radius: 5px; min-width: 30px; }
QScrollBar::handle:horizontal:hover { background: #aeb9c8; }
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal { width: 0; }
QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal { background: transparent; }

/* ---------- 进度条 ---------- */
QProgressBar {
    background: #e3e9f2; border: none; border-radius: 4px; max-height: 8px;
}
QProgressBar::chunk { background: #2f6bdf; border-radius: 4px; }

/* ---------- 计时卡片 ---------- */
QFrame#timerCard {
    background: #ffffff; border: 1px solid #e4e9f2; border-radius: 14px;
}
"""


def apply_theme(app: QApplication) -> None:
    """把全局主题应用到 QApplication。"""
    app.setStyleSheet(_QSS)
