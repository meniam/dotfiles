// The world outside Herdr: code editors, Finder/Explorer/the file manager. This computer only: a
// path on another machine means nothing to an app here.
import { appHome, exec, knownAgents, readTextFile, run, setShared, shared, window } from "herdr";
import { EDITORS } from "../files/model.js";
import {
  fileUri,
  pickDetectEditors,
  pickOpenInEditor,
  pickOpenWithDefault,
  pickOwnFileManager,
  pickReveal,
  revealError,
} from "../files/shell.js";
import { panelRun } from "./open.js";

const FOUND = "myazin-files.editors";
const ERROR = "myazin-files.error";
const FILE_MANAGER = "myazin-files.file-manager";

export const foundEditors = () => shared(FOUND) ?? [];
// Micro, the terminal editor, where it's on PATH: it opens in a new terminal tab.
const MICRO = "myazin-files.micro";
// Pictures of the apps the menu opens things in, by bundle id (and "finder"): paths under
// the app's home, for image(). macOS only; read once from each app's own icon.
const APP_ICONS = "myazin-files.app-icons";
const APP_ICON_DIR = "mods/myazin-files/.cache/apps";
// The app's .icns (Info.plist's CFBundleIconFile) as a 64px PNG, unless it's there already.
// An app with only an asset catalog has no .icns: no picture, and the menu keeps its glyph.
const APP_ICON = 'app="$1"; out="$2"; [ -s "$out" ] && exit 0; mkdir -p "$(dirname "$out")" || exit 1; ' +
  'name=$(/usr/bin/defaults read "$app/Contents/Info" CFBundleIconFile 2>/dev/null) || exit 1; ' +
  'case "$name" in *.icns) ;; *) name="$name.icns" ;; esac; ' +
  '/usr/bin/sips -s format png -Z 64 "$app/Contents/Resources/$name" --out "$out" >/dev/null 2>&1';
export const appIcons = () => shared(APP_ICONS) ?? {};
export const foundMicro = () => shared(MICRO) ?? null;

// settings.fileManager as { name, command }, or null for the platform's own: a command of
// one or more non-empty strings, else none. The sidebar shares it, since the menu is a copy
// of its own that reads no settings.
export function fileManagerOf(setting) {
  const command = Array.isArray(setting?.command) ? setting.command : [];
  if (!command.length || !command.every((part) => typeof part === "string" && part)) return null;
  return { name: typeof setting.name === "string" ? setting.name.trim() : "", command };
}
export const ownFileManager = () => fileManagerOf(shared(FILE_MANAGER));

// macOS entries are known by app ID, Windows and Linux ones by their program's path.
export const editorId = (e) => e.bundle ?? e.exe;

export const outsideMethods = {
  // macOS: one lookup per app ID, done once: Spotlight knows apps wherever they're
  // installed. Windows: one PowerShell process probes App Paths, PATH, and well-known
  // dirs for every candidate; first hit wins. Linux: one sh process looks each editor's
  // commands up on PATH. They store { name, bundle } or { name, exe } entries in shared
  // state.
  findEditors(cx, extra = []) {
    const pick = pickDetectEditors(EDITORS, extra, window()?.platform);
    cx.spawn(async (cx) => {
      const found = [];
      if (pick.kind === "single") {
        const r = await exec(pick.program, pick.args, {}).catch(() => null);
        const fields = r?.code === 0 ? r.stdout.split("\0") : [];
        for (let i = 0; i + 1 < fields.length; i += 2) found.push({ name: fields[i], exe: fields[i + 1] });
      } else {
        for (const probe of pick.probes) {
          const r = await exec(probe.program, probe.args, {}).catch(() => null);
          // mdfind prints where the app is: its icon comes from there.
          if (r?.code === 0 && r.stdout.trim()) found.push({ ...probe.editor, app: r.stdout.trim().split("\n")[0] });
        }
      }
      setShared(FOUND, found);
      if (window()?.platform === "macos") await this.readAppIcons(found);
      const micro = await exec("/bin/sh", ["-c", "command -v micro"], {}).catch(() => null);
      setShared(MICRO, micro?.code === 0 ? micro.stdout.trim() || null : null);
      cx.notify();
    });
  },

  async readAppIcons(found) {
    const apps = [
      ...found.filter((e) => e.app && e.bundle).map((e) => [e.bundle, e.app]),
      ["finder", "/System/Library/CoreServices/Finder.app"],
    ];
    const icons = {};
    for (const [id, app] of apps) {
      const rel = `${APP_ICON_DIR}/${id.replace(/[^a-zA-Z0-9._-]/g, "_")}.png`;
      const r = await exec("/bin/sh", ["-c", APP_ICON, "app-icon", app, `${appHome()}/${rel}`], {}).catch(() => null);
      if (r?.code === 0) icons[id] = rel;
    }
    setShared(APP_ICONS, icons);
  },

  shareFileManager(setting) {
    setShared(FILE_MANAGER, fileManagerOf(setting));
  },

  // Show diff: Git is part of this mod now (changes/), so it can always answer.
  findMyazinGit(cx) {
    setShared("myazin-files.has-changes", true);
    cx.notify();
  },

  findNewAgents(on, cx) {
    cx.spawn(async (cx) => {
      try {
        const known = await knownAgents({ on: on ?? null });
        setShared(
          "myazin-files.new-agents",
          known.filter((a) => a.installed).map((a) => ({ key: a.key, name: a.name, run: a.run, icon: a.icon, tint: a.tint })),
        );
      } catch {
        setShared("myazin-files.new-agents", []);
      }
      cx.notify();
    });
  },

  // Runs the platform's open command; a failure lands in the shared error slot the
  // sidebar renders as a message.
  async outside(cmd, what) {
    const r = await exec(cmd.program, cmd.args, {}).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) setShared(ERROR, `Could not ${what}: ${r.stderr?.trim() || "it failed"}`);
    else setShared(ERROR, null);
  },

  openInEditor(editor, path) {
    return this.outside(pickOpenInEditor(editor, path, window()?.platform), `open it in ${editor.name}`);
  },

  // A new terminal tab beside the viewer, Micro in it with the file.
  openInMicro(path, space) {
    panelRun("tab.new", { ...(space ? { space } : {}), name: path.split("/").pop(), folder: path.slice(0, path.lastIndexOf("/")) || "/", argv: [foundMicro(), path] });
  },

  // cx.open_url only accepts HTTP(S). Ask the system browser to open the saved
  // document directly. Its contents and its name never become shell source.
  openHtml(file) {
    if (!file || file.on || !/\.x?html?$/i.test(file.path)) return;
    const platform = window()?.platform;
    if (platform === "windows") return this.openWithDefault(file.path);
    if (!file.path.startsWith("/")) return;
    const script = platform === "linux"
      ? 'browser=$(xdg-settings get default-web-browser) && [ -n "$browser" ] && command -v gtk-launch >/dev/null && exec gtk-launch "$browser" "$1"; exec xdg-open "$1"'
      : `browser=$(/usr/bin/osascript -l JavaScript -e 'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.invalid/")).path.js') || exit 1
[ -n "$browser" ] && exec /usr/bin/open -a "$browser" "$1"`;
    return this.outside({ program: "sh", args: ["-c", script, "browser", fileUri(file.path)] }, "open the page in a browser");
  },

  openWithDefault(path) {
    return this.outside(pickOpenWithDefault(path, window()?.platform), "open it");
  },

  reveal(path) {
    const platform = window()?.platform, own = ownFileManager();
    return this.outside(own ? pickOwnFileManager(own, path) : pickReveal(path, platform), revealError(platform, own));
  },

  // The folder menu's Open in: the person's file manager, else whatever opens a folder here.
  openFolder(path) {
    const own = ownFileManager();
    if (!own) return this.openWithDefault(path);
    return this.outside(pickOwnFileManager(own, path), `open it in ${own.name || "the file manager"}`);
  },
};
