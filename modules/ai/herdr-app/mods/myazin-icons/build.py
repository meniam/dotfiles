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
import tempfile

HOME = os.path.expanduser("~")
VSCODE_APP = "/Applications/Visual Studio Code.app/Contents/Resources/app/extensions"
USER_EXTENSIONS = os.path.join(HOME, ".vscode/extensions")
USER_DATA = os.path.join(HOME, "Library/Application Support/Code/User")
HERE = os.path.dirname(os.path.abspath(__file__))
# VS Code's copy names an icon `rocket~-1732101792.svg` after the settings it was made with.
HASH = re.compile(r"~-?\d+(?=(\.clone)?\.svg$)")


def latest_theme():
    prefix = "pkief.material-icon-theme-"

    def registry(name, default):
        try:
            with open(os.path.join(USER_EXTENSIONS, name), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return default

    obsolete = registry(".obsolete", {})
    candidates = {}
    for path in glob.glob(os.path.join(USER_EXTENSIONS, prefix + "*")):
        name = os.path.basename(path)
        version = re.fullmatch(r"(\d+(?:\.\d+)*)(?:-[\w.-]+)?", name[len(prefix):])
        if version and name not in obsolete and os.path.isdir(path):
            candidates[name] = tuple(map(int, version[1].split(".")))
    if not candidates:
        sys.exit("Material Icon Theme isn't installed in VS Code")
    for entry in registry("extensions.json", []):
        if entry.get("identifier", {}).get("id", "").lower() == "pkief.material-icon-theme":
            name = entry.get("relativeLocation") or os.path.basename(entry.get("location", {}).get("path", ""))
            if name in candidates:
                return os.path.join(USER_EXTENSIONS, name)
            name = prefix + entry.get("version", "")
            if name in candidates:
                return os.path.join(USER_EXTENSIONS, name)
    return os.path.join(USER_EXTENSIONS, max(candidates, key=candidates.get))


def read_jsonc(path):
    """VS Code settings: comments and trailing commas allowed."""
    with open(path, encoding="utf-8") as f:
        text = f.read()
    comma = None
    out, i, quoted = [], 0, False
    while i < len(text):
        c = text[i]
        # Only a structural comma followed by whitespace or comments can trail.
        if comma is not None and not c.isspace() and not text.startswith(("//", "/*"), i):
            if c in "}]":
                out[comma] = " "
            comma = None
        if quoted:
            out.append(c)
            if c == "\\":
                out.append(text[i + 1:i + 2])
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
            if c == ",":
                comma = len(out)
            out.append(c)
        i += 1
    return json.loads("".join(out))


def read_settings(path):
    try:
        settings = read_jsonc(path)
        if not isinstance(settings, dict):
            raise ValueError("expected a settings object")
        associations = settings.get("files.associations", {})
        if not isinstance(associations, dict) or not all(isinstance(v, str) for v in associations.values()):
            raise ValueError("expected language IDs in files.associations")
        return settings
    except (OSError, ValueError, RecursionError) as error:
        print(f"Warning: ignoring settings in {path}: {error}", file=sys.stderr)
        return {}


def profile_settings():
    """The settings of the profile new windows open with, else the default profile's."""
    path = os.path.join(USER_DATA, "settings.json")
    settings = read_settings(path) if os.path.exists(path) else {}
    wanted = settings.get("window.newWindowProfile")
    if wanted:
        try:
            with open(os.path.join(USER_DATA, "globalStorage/storage.json"), encoding="utf-8") as f:
                storage = json.load(f)
        except (OSError, ValueError):
            return settings
        for profile in storage.get("userDataProfiles", []):
            if profile.get("name") == wanted:
                path = os.path.join(USER_DATA, "profiles", profile["location"], "settings.json")
                if os.path.exists(path):
                    settings.update(read_settings(path))
    return settings


def languages(associations):
    """Language ID -> ({extension}, {file name}), as VS Code's language contributions say."""
    out = {}
    packages = glob.glob(os.path.join(VSCODE_APP, "*/package.json"))
    packages += glob.glob(os.path.join(USER_EXTENSIONS, "*/package.json"))
    for path in packages:
        try:
            with open(path, encoding="utf-8") as f:
                package = json.load(f)
            contributes = package.get("contributes") if isinstance(package, dict) else None
        except (OSError, ValueError):
            continue
        entries = contributes.get("languages") if isinstance(contributes, dict) else None
        if not isinstance(entries, list):
            continue
        for lang in entries:
            if not isinstance(lang, dict) or not isinstance(lang.get("id"), str):
                continue
            exts, names = out.setdefault(lang["id"], (set(), set()))
            if isinstance(lang.get("extensions"), list):
                exts.update(e[1:].lower() for e in lang["extensions"] if isinstance(e, str) and e.startswith("."))
            if isinstance(lang.get("filenames"), list):
                names.update(n.lower() for n in lang["filenames"] if isinstance(n, str))
    # files.associations: only the plain forms, `*.ext` and a bare name.
    for pattern, lang in associations.items():
        exts, names = out.setdefault(lang, (set(), set()))
        if re.fullmatch(r"\*\.[^*?/\[\]]+", pattern):
            exts.add(pattern[2:].lower())
        elif not re.search(r"[*?/\[\]]", pattern):
            names.add(pattern.lower())
    return out


def build(theme, settings):
    with open(os.path.join(theme, "dist/material-icons.json"), encoding="utf-8") as f:
        data = json.load(f)
    defs = data["iconDefinitions"]
    file_of = {k: HASH.sub("", os.path.basename(v["iconPath"]))[: -len(".svg")] for k, v in defs.items()}
    pick = lambda section: {k.lower(): file_of[v] for k, v in (section or {}).items()}

    langs = languages(settings.get("files.associations") or {})

    def by_language(section, names, exts):
        lang_names, lang_exts = {}, {}
        for lang, icon in (section or {}).items():
            e, n = langs.get(lang, ((), ()))
            for x in sorted(e):
                if x not in exts:
                    lang_exts.setdefault(x, file_of[icon])
            for x in sorted(n):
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
    used = {table["file"], table["folder"]}
    for section in (table, table["light"]):
        for key in ("fileNames", "fileExtensions", "folderNames", "languageNames", "languageExtensions"):
            used.update(section[key].values())
    used.update(opened)
    used.update(opened.values())
    sources = {name: os.path.join(theme, "dist", defs[k]["iconPath"]) for k, name in file_of.items() if name in used}
    return table, sources


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--extension")
    ap.add_argument("--settings")
    args = ap.parse_args()
    theme = args.extension or latest_theme()
    settings = read_settings(args.settings) if args.settings else profile_settings()
    table, sources = build(theme, settings)

    icons = os.path.join(HERE, "icons")
    with tempfile.TemporaryDirectory(dir=HERE) as stage:
        fresh = os.path.join(stage, "icons")
        old = os.path.join(stage, "old")
        os.mkdir(fresh)
        theme_root = os.path.realpath(theme)
        for name, path in sources.items():
            path = os.path.realpath(path)
            if (os.path.commonpath((theme_root, path)) != theme_root
                    or not path.endswith(".svg") or not os.path.isfile(path)):
                sys.exit(f"Expected an SVG file inside the theme: {path}")
            shutil.copyfile(path, os.path.join(fresh, name + ".svg"))
        temp = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=HERE, delete=False)
        try:
            with temp as f:
                f.write(json.dumps(table, ensure_ascii=False, separators=(",", ":")))
            if os.path.isdir(icons):
                os.rename(icons, old)
            try:
                os.rename(fresh, icons)
                try:
                    os.replace(temp.name, os.path.join(HERE, "icons.json"))
                except OSError:
                    # Put both parts of the previous pack back if publication fails.
                    os.rename(icons, fresh)
                    raise
            except OSError:
                if os.path.isdir(old):
                    os.rename(old, icons)
                raise
        finally:
            if os.path.exists(temp.name):
                os.remove(temp.name)
    shutil.copyfile(os.path.join(theme, "LICENSE.txt"), os.path.join(HERE, "LICENSE-material-icon-theme.txt"))
    print(f"{table['source']}: {len(sources)} icons, {len(table['fileNames'])} names, "
          f"{len(table['fileExtensions'])} extensions, {len(table['folderNames'])} folders, "
          f"{len(table['languageNames'])} + {len(table['languageExtensions'])} by language")


if __name__ == "__main__":
    main()
