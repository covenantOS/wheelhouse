#!/usr/bin/env python3
"""Render packaging/wheelhouse/icon.ico: the placeholder Wheelhouse mark.

A dark rounded tile with an "S" over an arc-sweep underline. Run from the repo
root: python3 packaging/wheelhouse/make-icon.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).with_name("icon.ico")
SIZES = [16, 24, 32, 48, 64, 128, 256]
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

BG = (24, 28, 36, 255)
FG = (232, 238, 247, 255)
ARC = (96, 165, 250, 255)


def render(size: int) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    pad = max(1, round(size * 0.03))
    radius = round(size * 0.22)
    draw.rounded_rectangle(
        [pad, pad, size - pad - 1, size - pad - 1], radius=radius, fill=BG
    )
    font = ImageFont.truetype(FONT, round(size * 0.58))
    left, top, right, bottom = draw.textbbox((0, 0), "S", font=font)
    w, h = right - left, bottom - top
    tx = (size - w) / 2 - left
    ty = (size - h) / 2 - top - size * 0.05
    draw.text((tx, ty), "S", font=font, fill=FG)
    arc_y = size * 0.74
    draw.arc(
        [size * 0.24, arc_y - size * 0.05, size * 0.76, arc_y + size * 0.09],
        start=200,
        end=340,
        fill=ARC,
        width=max(1, round(size * 0.045)),
    )
    return img


def main() -> None:
    largest = render(256)
    largest.save(OUT, format="ICO", sizes=[(s, s) for s in SIZES])
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, sizes {SIZES})")


if __name__ == "__main__":
    main()
