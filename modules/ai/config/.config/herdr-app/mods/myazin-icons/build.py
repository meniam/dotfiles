#!/usr/bin/env python3
"""Rebuilds icons.json and icons/ from the Material Icon Theme installed in VS Code.

VS Code writes the theme's dist/material-icons.json with the owner's settings already applied
(material-icon-theme.folders.associations, folders.color), so the table here matches what the
VS Code explorer shows. Language rules are resolved to names and extensions here, because Herdr
knows no language IDs: a file VS Code gives a language (by its extensions, file names and the
profile's files.associations) gets that language's icon when no name or extension rule matched.

Run: python3 -I build.py [--extension DIR] [--settings FILE]
"""

import argparse
import glob
import json
import os
import re
import shutil
import sys

HOME = os.path.expanduser("~")
VSCODE_APP = "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions"
USER_EXTENSIONS = os.path.join(HOME, ".vscode/extensions")
USER_DATA = os.path.join(HOME, "Library/Application Support/Code/User")
HERE = os.path.dirname(os.path.abspath(__file__))
# VS Code's copy names an icon `rocket~-1732101792.svg` after the settings it was made with.
HASH = re.compile(r"~-?\d+(?=(\.clone)?\.svg$)")


def latest_theme():
    found = sorted(glob.glob(os.path.join(USER_EXTENSIONS, "pkief.material-icon-theme-*")))
    if not found:
        sys.exit("Material Icon Theme isn't installed in VS Code")
    return found[-1]


def read_jsonc(path):
    """VS Code settings: comments and trailing commas allowed."""
    text = open(path, encoding="utf-8").read()
    out, i, quoted = [], 0, False
    while i < len(text):
        c = text[i]
        if quoted:
            out.append(c)
            if c == "\\":
                out.append(text[i + 1])
                i += 1
            elif c == '"':
                quoted = False
        elif c == '"':
            quoted = True
            out.append(c)
        elif text.startswith("//", i):
            i = text.find("\n", i)
            i = len(text) if i == -1 else i
            continue
        elif text.startswith("/*", i):
            i = text.index("*/", i) + 2
            continue
        else:
            out.append(c)
        i += 1
    return json.loads(re.sub(r",(\s*[}\]])", r"\1", "".join(out)))


def profile_settings():
    """The settings of the profile new windows open with, else the default profile's."""
    paths = [os.path.join(USER_DATA, "settings.json")]
    try:
        storage = json.load(open(os.path.join(USER_DATA, "globalStorage/storage.json")))
        wanted = read_jsonc(paths[0]).get("window.newWindowProfile")
        for p in storage.get("userDataProfiles", []):
            if p.get("name") == wanted:
                paths.append(os.path.join(USER_DATA, "profiles", p["location"], "settings.json"))
    except (OSError, ValueError):
        pass
    settings = {}
    for path in paths:
        if os.path.exists(path):
            settings.update(read_jsonc(path))
    return settings


def languages(associations):
    """Language ID -> ({extension}, {file name}), as VS Code's language contributions say."""
    out = {}
    packages = glob.glob(os.path.join(VSCODE_APP, "*/package.json"))
    packages += glob.glob(os.path.join(USER_EXTENSIONS, "*/package.json"))
    for path in packages:
        try:
            contributes = json.load(open(path, encoding="utf-8")).get("contributes") or {}
        except (OSError, ValueError):
            continue
        for lang in contributes.get("languages") or []:
            exts, names = out.setdefault(lang["id"], (set(), set()))
            exts.update(e.lower()[1:] for e in lang.get("extensions", []) if e.startswith("."))
            names.update(n.lower() for n in lang.get("filenames", []))
    # files.associations: only the plain forms, `*.ext` and a bare name.
    for pattern, lang in associations.items():
        exts, names = out.setdefault(lang, (set(), set()))
        if re.fullmatch(r"\*\.[^*?/\[\]]+", pattern):
            exts.add(pattern[2:].lower())
        elif not re.search(r"[*?/\[\]]", pattern):
            names.add(pattern.lower())
    return out


def build(theme, settings):
    data = json.load(open(os.path.join(theme, "dist/material-icons.json"), encoding="utf-8"))
    defs = data["iconDefinitions"]
    file_of = {k: HASH.sub("", os.path.basename(v["iconPath"]))[: -len(".svg")] for k, v in defs.items()}
    pick = lambda section: {k.lower(): file_of[v] for k, v in (section or {}).items()}

    langs = languages(settings.get("files.associations") or {})

    def by_language(section, names, exts):
        lang_names, lang_exts = {}, {}
        for lang, icon in (section or {}).items():
            e, n = langs.get(lang, ((), ()))
            for x in e:
                if x not in exts:
                    lang_exts.setdefault(x, file_of[icon])
            for x in n:
                if x not in names:
                    lang_names.setdefault(x, file_of[icon])
        return lang_names, lang_exts

    names, exts, folders = pick(data["fileNames"]), pick(data["fileExtensions"]), pick(data["folderNames"])
    lang_names, lang_exts = by_language(data.get("languageIds"), names, exts)

    opened = {file_of[data["folder"]]: file_of[data["folderExpanded"]]}
    for closed_map, open_map in (
        (data["folderNames"], data["folderNamesExpanded"]),
        (data.get("light", {}).get("folderNames") or {}, data.get("light", {}).get("folderNamesExpanded") or {}),
    ):
        for k, v in closed_map.items():
            if k in open_map:
                opened[file_of[v]] = file_of[open_map[k]]

    light = data.get("light") or {}
    light_names, light_exts = pick(light.get("fileNames")), pick(light.get("fileExtensions"))
    light_lang_names, light_lang_exts = by_language(light.get("languageIds"), {}, {})
    table = {
        "source": f"material-icon-theme {data.get('version') or os.path.basename(theme).rsplit('-', 1)[-1]} (VS Code)",
        "file": file_of[data["file"]],
        "folder": file_of[data["folder"]],
        "fileNames": names,
        "fileExtensions": exts,
        "folderNames": folders,
        "languageNames": lang_names,
        "languageExtensions": lang_exts,
        "open": opened,
        "light": {
            "fileNames": light_names,
            "fileExtensions": light_exts,
            "folderNames": pick(light.get("folderNames")),
            "languageNames": light_lang_names,
            "languageExtensions": light_lang_exts,
        },
    }
    used = {file_of[k] for k in defs}
    return table, used, file_of


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--extension", default=None)
    args = ap.parse_args()
    theme = args.extension or latest_theme()
    table, used, _ = build(theme, profile_settings())

    icons = os.path.join(HERE, "icons")
    fresh = icons + ".new"
    shutil.rmtree(fresh, ignore_errors=True)
    os.makedirs(fresh)
    for path in glob.glob(os.path.join(theme, "icons/*.svg")):
        name = HASH.sub("", os.path.basename(path))
        if name[: -len(".svg")] in used:
            shutil.copyfile(path, os.path.join(fresh, name))
    missing = sorted(n for n in used if not os.path.exists(os.path.join(fresh, n + ".svg")))
    if missing:
        sys.exit(f"icons the table names but the theme lacks: {missing}")
    shutil.rmtree(icons)
    os.rename(fresh, icons)
    shutil.copyfile(os.path.join(theme, "LICENSE.txt"), os.path.join(HERE, "LICENSE-material-icon-theme.txt"))
    with open(os.path.join(HERE, "icons.json"), "w", encoding="utf-8") as f:
        json.dump(table, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{table['source']}: {len(used)} icons, {len(table['fileNames'])} names, "
          f"{len(table['fileExtensions'])} extensions, {len(table['folderNames'])} folders, "
          f"{len(table['languageNames'])} + {len(table['languageExtensions'])} by language")


if __name__ == "__main__":
    main()
