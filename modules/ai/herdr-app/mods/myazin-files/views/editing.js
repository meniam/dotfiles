// Keep the editor, Markdown layout and Lezer off the file browser's startup path.
import { readTextFile } from "herdr";
import { LIVE_MAX_CHARS, isMarkdown } from "../files/model.js";
import { TextButton } from "./ui.js";

const MAX_EDIT_CHARS = 1000000;
const MESSAGE_MS = 2500;

export async function loadEditor() {
  const [{ editorMethods }, { liveMethods }] = await Promise.all([import("./editor.js"), import("./live.js")]);
  return { ...editorMethods, ...liveMethods };
}

export const editingMethods = {
  // Edit can't open a picture or a file cut short for the viewer. A file on another machine
  // opens too: it saves there through a conditional write (files/remote.js).
  canEdit() {
    const file = this.file;
    return Boolean(file && this.text !== undefined && !this.problem && (!this.ed || this.edReadOnly) && this.editable !== false);
  },

  // The tab was editing before the mod reloaded or the window reopened: edit again.
  // A markdown file in Preview opens read-only the same way.
  resumeEditing(cx, source) {
    const asked = this.viewerEntry()?.editing ?? this.viewerEditing;
    if (this.ed || this.edStarting || this.editable === false) return;
    if (this.text === undefined || this.problem || !this.file) return;
    if (asked) this.startEditing(cx, { source });
    else if (isMarkdown(this.file.path) && this.markdownView() === "preview" && this.text.length <= LIVE_MAX_CHARS) this.startEditing(cx, { readOnly: true, source });
  },

  editorActions() {
    if (this.ed && !this.edReadOnly) return this.editingActions();
    if (!this.canEdit()) return [];
    return [TextButton({ id: "viewer-edit", label: "Edit", onClick: (cx) => this.startEditing(cx) })];
  },

  startEditing(cx, { readOnly = false, source } = {}) {
    const file = this.file;
    if (this.ed && this.edReadOnly && !readOnly) return this.editFromReading(cx);
    if (!file || this.ed || this.edStarting) return;
    this.edStarting = file;
    this.editorError = null;
    cx.spawn(async (cx) => {
      try {
        const [methods, raw] = await Promise.all([
          this.openEditor ? null : loadEditor(),
          source ?? readTextFile(file.path, { on: file.on }).catch(() => null),
        ]);
        if (this.closed || this.file !== file || this.ed) return;
        if (readOnly && this.markdownView() !== "preview") return;
        if (raw === null || raw.includes("\0") || raw.length > MAX_EDIT_CHARS) {
          this.editable = false;
          this.editorError = raw === null ? "This file can't be read." : "This file can't be edited here: it's binary or too large.";
          return;
        }
        if (methods) {
          Object.assign(this, methods);
          this.initEditor();
        }
        this.openEditor(file, raw, cx, readOnly);
        if (!readOnly) await this.offerDraft(file, raw, cx);
      } catch (error) {
        if (this.file !== file || this.closed) return;
        this.editable = false;
        this.editorError = "Could not open the editor: " + (error?.message ?? error);
      } finally {
        if (this.edStarting === file) {
          this.edStarting = null;
          if (!this.closed) cx.notify();
        }
      }
    });
  },

  flash(text, cx, error = false) {
    const at = Date.now();
    this.edMessage = { text, error, at };
    cx.notify();
    cx.timer.after(MESSAGE_MS, (cx) => {
      if (this.edMessage?.at === at) {
        this.edMessage = null;
        cx.notify();
      }
    });
  },
};
