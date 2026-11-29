# The ram face @^_^@ of the app icon (~/.config/herdr-app/app-icon/ram.png) on a transparent
# background, for the brand line: icons/ram-face.png.
# Run: uv run --with pillow python build/ram-face.py  (from the mod folder)
# Coordinates are the icon's 1024 px ones; spirals as in app-icon/ram.py, the carets and the
# mouth measured from ram.png.
import math
from pathlib import Path
from PIL import Image, ImageDraw

SS = 4  # supersampling
W = 20  # stroke width (the icon has 24)
WHITE, GRAY = (250, 250, 250, 255), (75, 75, 75, 255)  # the icon has gray 55
BOX = (229, 288, 795, 432)  # the face with a 4 px margin
SCALE = 0.5  # 1024 px icon -> output

layer = Image.new("RGBA", (1024 * SS, 1024 * SS), (0, 0, 0, 0))
d = ImageDraw.Draw(layer)


def stroke(pts, col):
    p = [(x * SS, y * SS) for x, y in pts]
    r = W * SS / 2
    for (x0, y0), (x1, y1) in zip(p, p[1:]):
        steps = max(1, int(math.hypot(x1 - x0, y1 - y0) / 2))
        for j in range(steps + 1):
            x = x0 + (x1 - x0) * j / steps
            y = y0 + (y1 - y0) * j / steps
            d.ellipse((x - r, y - r, x + r, y + r), fill=col)


def spiral(cx, cy, mirror, col):
    a, t0, rmax = 7.0, 1.7, 62
    tmax = rmax / a
    k = math.radians(-55) - tmax
    pts = []
    for i in range(401):
        t = t0 + (tmax - t0) * i / 400
        r = a * t
        ang = t + k
        x, y = r * math.cos(ang), r * math.sin(ang)
        pts.append((cx - x if mirror else cx + x, cy + y))
    stroke(pts, col)


def caret(cx, col):
    stroke([(cx - 23, 327), (cx, 304), (cx + 23, 327)], col)


spiral(292, 372, False, WHITE)
caret(399, GRAY)
stroke([(472, 417.5), (549, 417.5)], WHITE)  # the mouth: 462..559 x 407..428
caret(623, GRAY)
spiral(1024 - 292, 372, True, GRAY)

box = tuple(v * SS for v in BOX)
face = layer.crop(box)
size = (round((BOX[2] - BOX[0]) * SCALE), round((BOX[3] - BOX[1]) * SCALE))
out = Path(__file__).resolve().parent.parent / "icons" / "ram-face.png"
face.resize(size, Image.LANCZOS).save(out)
print(out, size)
