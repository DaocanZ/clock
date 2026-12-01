"""生成 App 图标：蓝色圆角方块 + 白色表盘 + 蓝色指针。

用法：python android/tools/make_icons.py
输出：
  android/web/icons/icon-192.png、icon-512.png、icon-maskable-512.png
  android/wrapper/res/mipmap-*/ic_launcher.png
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
WEB_ICONS = ROOT / "web" / "icons"
RES = ROOT / "wrapper" / "res"

BLUE = (47, 107, 223, 255)
BLUE_DARK = (31, 79, 160, 255)
WHITE = (255, 255, 255, 255)

SCALE = 4  # 超采样，保证边缘圆润


def rounded_rect_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    """画一个 size×size 的图标，返回 RGBA。"""
    s = size * SCALE
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 背景：竖直渐变，让图标更有质感
    for y in range(s):
        t = y / max(1, s - 1)
        color = tuple(
            int(BLUE[i] * (1 - t) + BLUE_DARK[i] * t) for i in range(3)
        ) + (255,)
        draw.line([(0, y), (s, y)], fill=color)

    # 圆角（maskable 图标四周仍要留安全区，但背景本身可满版）
    radius = int(s * (0.24 if not maskable else 0.5))
    mask = rounded_rect_mask(s, radius)
    img.putalpha(mask)

    # 表盘中心区域（maskable 需要更小的主体）
    cx = cy = s / 2
    face_r = s * (0.30 if not maskable else 0.235)
    ring_w = s * 0.035

    draw.ellipse(
        (cx - face_r, cy - face_r, cx + face_r, cy + face_r),
        fill=WHITE,
    )
    # 内圈淡淡的蓝
    inset = face_r * 0.12
    draw.ellipse(
        (cx - face_r + inset, cy - face_r + inset, cx + face_r - inset, cy + face_r - inset),
        outline=(47, 107, 223, 40),
        width=max(1, int(ring_w * 0.5)),
    )

    hand_w = max(2, int(s * 0.045))
    # 时针：指向 12 点
    draw.line(
        [(cx, cy), (cx, cy - face_r * 0.58)],
        fill=BLUE,
        width=hand_w,
    )
    # 分针：指向 3 点
    draw.line(
        [(cx, cy), (cx + face_r * 0.70, cy)],
        fill=BLUE,
        width=hand_w,
    )
    # 中心圆点
    dot = hand_w * 0.75
    draw.ellipse((cx - dot, cy - dot, cx + dot, cy + dot), fill=BLUE)

    # 顶部一颗小白点，像秒针起点
    dot_r = s * 0.018
    draw.ellipse(
        (cx - dot_r, cy - face_r * 0.86 - dot_r, cx + dot_r, cy - face_r * 0.86 + dot_r),
        fill=WHITE,
    )

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    WEB_ICONS.mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        draw_icon(size).save(WEB_ICONS / f"icon-{size}.png")
    draw_icon(512, maskable=True).save(WEB_ICONS / "icon-maskable-512.png")

    # Android launcher 图标（mipmap 密度）
    densities = {
        "mdpi": 48,
        "hdpi": 72,
        "xhdpi": 96,
        "xxhdpi": 144,
        "xxxhdpi": 192,
    }
    for density, size in densities.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        draw_icon(size).save(folder / "ic_launcher.png")

    print("icons written:", WEB_ICONS)
    print("launcher icons:", RES)


if __name__ == "__main__":
    main()
