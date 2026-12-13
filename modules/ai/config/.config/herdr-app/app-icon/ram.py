import sys, math
from PIL import Image, ImageDraw
src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert("RGBA"); px = im.load()
# стереть > и < фоном строки
for y in range(290, 448):
    bg = px[180, y]
    for x in list(range(212, 364)) + list(range(660, 812)):
        px[x, y] = bg
SS = 4
layer = Image.new("RGBA", (1024*SS, 1024*SS), (0,0,0,0)); d = ImageDraw.Draw(layer)
W = 24
WHITE, GRAY = (250,250,250,255), (55,55,55,255)
def stroke(pts, col):
    p = [(x*SS, y*SS) for x, y in pts]
    r = W*SS/2
    for (x0, y0), (x1, y1) in zip(p, p[1:]):
        steps = max(1, int(math.hypot(x1-x0, y1-y0) / 2))
        for j in range(steps + 1):
            x = x0 + (x1-x0)*j/steps; y = y0 + (y1-y0)*j/steps
            d.ellipse((x-r, y-r, x+r, y+r), fill=col)
def spiral(cx, cy, mirror, col):
    a, t0, rmax = 7.0, 1.7, 62
    tmax = rmax / a
    k = math.radians(-55) - tmax
    pts = []
    n = 400
    for i in range(n+1):
        t = t0 + (tmax - t0) * i / n
        r = a * t; ang = t + k
        x = r*math.cos(ang); y = r*math.sin(ang)
        pts.append((cx - x if mirror else cx + x, cy + y))
    stroke(pts, col)
spiral(292, 372, False, WHITE)
spiral(1024-292, 372, True, GRAY)
small = layer.resize((1024,1024), Image.LANCZOS)
im.alpha_composite(small)
im.save(out)
