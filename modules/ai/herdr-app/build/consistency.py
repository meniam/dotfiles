#!/usr/bin/env python3
"""Checks the myazin-* Herdr mods against the house style in
modules/ai/config/.config/herdr-app/mods/AGENTS.md ("Как оформляем моды myazin-*").

Only what can be told from the code: off-scale font sizes and radii, theme colours
a theme may lack, lavender written by hand, menu headings, the old selection fill,
messages without a final stop, a hover "⋯" on rows, names re-exported but used
unimported. A screen still has to be looked at.

    python3 modules/ai/herdr-app/build/consistency.py [mod ...]

Prints file:line and the rule; exits 1 when an error (a crash risk) is found.
"""
import os
import re
import sys

MODS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "mods")

# The scales of AGENTS.md. A size or radius off them is flagged, wherever it's written.
TEXT_SCALE = {10, 11, 12, 12.8, 13}
RADIUS_SCALE = {4, 6, 7, 10}
# Files allowed to spell the lavender out: where fieldBorder and activeFill live.
LAVENDER_HOME = re.compile(r"(^|/)(field|look)\.js$|/views/ui\.js$")
# Theme colours not every theme has: an unset colour stops the render.
RISKY_COLOURS = ("t.hit",)
SKIP_DIRS = {"build", "vendor", "node_modules", "tests", "helper", "integrations", ".cache"}


def files_of(mod):
    for root, dirs, names in os.walk(os.path.join(MODS, mod)):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in names:
            if name.endswith(".js") and not name.endswith(".d.ts"):
                yield os.path.join(root, name)


def number(s):
    try:
        return float(s)
    except ValueError:
        return None


def check(path, text, report):
    rel = os.path.relpath(path, MODS)
    lines = text.split("\n")

    def at(i):
        return f"{rel}:{i + 1}"

    for i, line in enumerate(lines):
        code = line.split("//", 1)[0]
        for m in re.finditer(r"text_size\(([0-9.]+)\)", code):
            if number(m.group(1)) not in TEXT_SCALE:
                report("warn", at(i), f"font size {m.group(1)} is off the scale {sorted(TEXT_SCALE)}")
        for m in re.finditer(r"\brounded\(([0-9.]+)\)", code):
            if number(m.group(1)) not in RADIUS_SCALE:
                report("warn", at(i), f"radius {m.group(1)} is off the scale {sorted(RADIUS_SCALE)}")
        for colour in RISKY_COLOURS:
            if re.search(re.escape(colour) + r"\b", code):
                report("error", at(i), f"{colour}: not every theme has it, and an unset colour stops the render")
        # A mod's own copy of activeFill or fieldBorder spells it out (AGENTS.md: change them all).
        own_copy = any(re.search(r"(function|const)\s+(activeFill|fieldBorder)\b", l) for l in lines[max(0, i - 4): i + 1])
        if re.search(r"b4befe|7287fd", code, re.I) and not LAVENDER_HOME.search(path) and not own_copy:
            report("warn", at(i), "lavender written by hand: use fieldBorder(t, true) or activeFill(t)")
        if re.search(r"\bMenuLabel\(", code) and "function MenuLabel" not in code:
            report("warn", at(i), "menu heading: menus have no group headings, the rows say what they are")
        if re.search(r"\.bg\(t\.selected\)", code):
            report("warn", at(i), "selection fill t.selected: use activeFill(t)")
        if re.search(r'\.child\("⋯"\)', code):
            report("warn", at(i), "a ⋯ button on a row: the row's menu opens on a right click")
        for m in re.finditer(r'\bMessage\("([^"]+)"', code):
            if not m.group(1).rstrip().endswith((".", "…", "?", "!")):
                report("warn", at(i), f'message "{m.group(1)}" has no final stop')

    # `export { … } from` passes names on without binding them here.
    imported = set()
    for m in re.finditer(r"^import\s*\{([^}]*)\}", text, re.M):
        imported |= {n.split(" as ")[-1].strip() for n in m.group(1).split(",") if n.strip()}
    for m in re.finditer(r"^export\s*\{([^}]*)\}\s*from", text, re.M):
        body = "\n".join(l for l in lines if not re.match(r"\s*(import|export\s*\{)", l))
        for name in (n.split(" as ")[-1].strip() for n in m.group(1).split(",")):
            if name and name not in imported and re.search(r"(?<![\w.])" + re.escape(name) + r"\b", body):
                defined = re.search(r"(function|const|let|class)\s+" + re.escape(name) + r"\b", body)
                if not defined:
                    report("error", f"{rel}", f"{name} is re-exported and used here but not imported")


def main():
    mods = sys.argv[1:] or sorted(d for d in os.listdir(MODS) if d.startswith("myazin-"))
    found = {"error": 0, "warn": 0}

    def report(level, where, what):
        found[level] += 1
        print(f"{level:5} {where}  {what}")

    for mod in mods:
        for path in sorted(files_of(mod)):
            with open(path, encoding="utf-8", errors="ignore") as f:
                check(path, f.read(), report)
    print(f"\n{found['error']} errors, {found['warn']} warnings in {', '.join(mods)}")
    sys.exit(1 if found["error"] else 0)


if __name__ == "__main__":
    main()
