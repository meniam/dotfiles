// Run with node tests/bench-editor.mjs. Use the same plain text in each
// engine. These are selection and edit calls, without layout or painting.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "myazin-editor-bench-"));
const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
try {
  for (const file of ["doc.js", "core.js"]) copyFileSync(new URL("../editor/" + file, import.meta.url), join(folder, file));
  writeFileSync(join(folder, "mod.json"), JSON.stringify({ title: "Editor benchmark", place: "none" }));
  for (const [lines, pairs] of [
    [1000, 20],
    [10000, 8],
    [50000, 2],
  ]) {
    writeFileSync(
      join(folder, "main.js"),
      `
      import { View, div } from "gpui-kit";
      import { EditorState } from "gpui-base";
      import { EditorCore } from "./core.js";
      export default class Bench extends View {
        init() {
          const text = "a = 1;\\n".repeat(${lines});
          this.times = [];
          for (const native of [true, false]) {
            const editor = native ? EditorState.new({ value: text, language: "txt", soft_wrap: false }) : new EditorCore(text);
            function change(at, count, value) {
              if (native) {
                editor.set_selected_range({ start: at, end: at + count });
                editor.replace(value);
              } else {
                editor.change(at, at + count, value);
                editor.takeChanges();
              }
            }
            change(0, 0, "x");
            change(0, 1, "");
            for (const [at, value] of [[0, "x"], [text.length, "x"], [0, "\\n"]]) {
              const start = Date.now();
              for (let i = 0; i < ${pairs}; i++) {
                change(at, 0, value);
                change(at, 1, "");
              }
              this.times.push(Date.now() - start);
              if ((native ? editor.value() : editor.text()) !== text) throw Error("Text mismatch.");
            }
            if (native) editor.release();
          }
        }
        render() { return div().child(this.times.join(",")); }
      }`,
    );
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const spec = execFileSync("herdr-app", ["check", folder, "--print-spec"], { encoding: "utf8", timeout: 15000 });
      samples.push(/text "([0-9,]+)"/.exec(spec)[1].split(",").map(Number));
    }
    const [top, end, newline, filesTop, filesEnd, filesNewline] = samples[0].map((_, i) =>
      median(samples.map((sample) => sample[i])),
    );
    console.log({
      lines,
      edits: pairs * 2,
      nativeMs: { top, end, newline },
      filesMs: { top: filesTop, end: filesEnd, newline: filesNewline },
    });
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
