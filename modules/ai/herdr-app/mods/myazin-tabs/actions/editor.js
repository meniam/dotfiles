// Opens the focused terminal's folder (where it is now, after any cd) in a code editor.
// Idea from CacaoRick/herdr-open-vscode (MIT), which does this for VS Code alone. The
// editors are the ones Myazin Files found on this computer (shared "myazin-files.editors",
// actions/outside.js findEditors there), in its order: VS Code first when it's installed.
// "editor:<name>" picks one by name. This computer only: a folder on another machine
// would need the editor's remote extension.
import { exec, focused, notify, shared, spaces, window } from "herdr";

const EDITORS = "myazin-files.editors";

/** @param {string} title @param {string} body */
const fail = (title, body) => notify({ title, body, level: "error", timeout: 5000 });

export const editorMethods = {
  /** @param {string} [name] */
  async openInEditor(name) {
    const f = focused();
    const space = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
    const folder = f?.cwd || space?.folder;
    if (!folder) return fail("No folder to open", "This terminal has no folder yet.");
    if (space?.machine) return fail("Can't open a remote folder", `${folder} is on ${space.machine}.`);
    // Typora reads only markdown, so it never opens a folder.
    /** @type {{ name: string, bundle?: string, exe?: string, markdown?: boolean }[]} */
    const found = /** @type {any} */ (shared(EDITORS)) ?? [];
    const editors = found.filter((e) => !e.markdown);
    const editor = name ? editors.find((e) => e.name.toLowerCase() === name.toLowerCase()) : editors[0];
    if (!editor) return fail("No code editor found", name ? `${name} isn't installed, or Myazin Files hasn't found it yet.` : "Myazin Files hasn't found one on this computer.");
    const [program, args] = window()?.platform === "macos" ? ["open", ["-b", editor.bundle, folder]] : [editor.exe, [folder]];
    const r = await exec(program, args, {}).catch((e) => ({ code: 1, stderr: String(e) }));
    if (r.code !== 0) fail(`Could not open ${editor.name}`, r.stderr?.trim() || "it failed");
  },
};
