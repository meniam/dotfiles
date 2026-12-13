"""Render one page of a local PDF into the viewer's private cache.

argv: cache folder, viewer id, PDF path, page (from 1; 0 counts pages only), width in px.
Prints {"pages", "page", "name", "width", "height"} as JSON, or exits non-zero.

The PDF is checked first (a regular file, at most MAX_BYTES, starting %PDF-), then drawn
by a fixed renderer given every value as a separate argument: PDFKit on macOS
(files/pdf.jxa through osascript), else poppler's pdftoppm and pdfinfo when installed.
Neither runs the document's scripts or fetches anything. The PNG is checked like a
Markdown picture and published under a name made from its bytes (files/media.py publish).
"""

import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

MAX_BYTES = 200 * 1024 * 1024
MAX_PAGE = 100000
MAX_WIDTH = 2400
PIXEL_CAP = 24_000_000
TIMEOUT = 30
HERE = Path(__file__).resolve().parent


def media():
    spec = importlib.util.spec_from_file_location("myazin_media", HERE / "media.py")
    if spec is None or spec.loader is None:
        raise ValueError("files/media.py is missing")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def checked(path):
    real = Path(path).resolve(strict=True)
    fd = os.open(real, os.O_RDONLY | os.O_NONBLOCK | getattr(os, "O_NOFOLLOW", 0))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES or info.st_size < 8:
            raise ValueError("Not a PDF this viewer reads")
        head = os.pread(fd, 1024, 0)
    finally:
        os.close(fd)
    if b"%PDF-" not in head:
        raise ValueError("Not a PDF")
    return real


def render_macos(pdf, page, out, width):
    result = subprocess.run(
        ["/usr/bin/osascript", "-l", "JavaScript", str(HERE / "pdf.jxa"), str(pdf), str(page), str(out), str(width), str(PIXEL_CAP)],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=TIMEOUT, check=False,
    )
    if result.returncode:
        raise ValueError("PDFKit couldn't draw the page")
    return json.loads(result.stdout)


def render_poppler(pdf, page, out, width):
    info = shutil.which("pdfinfo")
    draw = shutil.which("pdftoppm")
    if not info or not draw:
        raise ValueError("No PDF renderer: install poppler (pdftoppm, pdfinfo)")
    selected = ["-f", str(page), "-l", str(page)] if page else []
    result = subprocess.run(
        [info, *selected, "--", str(pdf)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=TIMEOUT, check=False, env={**os.environ, "LC_ALL": "C"},
    )
    found = re.search(rb"^Pages:\s+(\d+)", result.stdout, re.M)
    if result.returncode or not found:
        raise ValueError("pdfinfo couldn't read the PDF")
    pages = int(found.group(1))
    if page == 0:
        return {"pages": pages, "width": 0, "height": 0}
    if page > pages:
        raise ValueError("No such page")
    # Bound both axes before Poppler allocates the bitmap, including very tall pages.
    size = re.search(rb"^Page\s+\d+ size:\s+([\d.]+) x ([\d.]+) pts", result.stdout, re.M)
    longest = width
    if size:
        w, h = map(float, size.groups())
        if min(w, h) <= 0 or not math.isfinite(w + h):
            raise ValueError("Invalid page size")
        longest = round(min(math.isqrt(PIXEL_CAP), width * max(w, h) / w))
    stem = str(out)[: -len(".png")]
    result = subprocess.run(
        [draw, *selected, "-png", "-singlefile", "-scale-to", str(longest), "--", str(pdf), stem],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=TIMEOUT, check=False,
    )
    if result.returncode:
        raise ValueError("pdftoppm couldn't draw the page")
    return {"pages": pages, "width": 0, "height": 0}


def main(cache_dir, owner, path, page, width):
    if not re.fullmatch(r"v[a-zA-Z0-9]+", owner):
        raise ValueError("Invalid viewer ID")
    page = int(page)
    width = max(200, min(MAX_WIDTH, int(width)))
    if not 0 <= page <= MAX_PAGE:
        raise ValueError("Invalid page")
    pdf = checked(path)
    cache = Path(cache_dir)
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    if cache.is_symlink():
        raise ValueError("Invalid cache")
    with tempfile.TemporaryDirectory(dir=cache, prefix=".pdf-") as work:
        out = Path(work) / "page.png"
        render = render_macos if sys.platform == "darwin" else render_poppler
        info = render(pdf, page, out, width)
        pages = int(info["pages"])
        if page == 0:
            print(json.dumps({"pages": pages, "page": 0, "name": None, "width": 0, "height": 0}))
            return
        tool = media()
        if out.stat().st_size > tool.MAX_BYTES:
            raise ValueError("Rendered page too large")
        data = out.read_bytes()
        _, w, h = tool.dimensions(data)
        name = tool.publish(cache, f"{owner}-p{page}", data)
    print(json.dumps({"pages": pages, "page": page, "name": name, "width": w, "height": h}))


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (ValueError, OSError, KeyError, subprocess.SubprocessError, json.JSONDecodeError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
