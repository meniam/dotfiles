import { oid } from "./snapshot.js";
import { safePath, output } from "./review.js";

export const patches = (range, path, whole = false, before = null) => [
  "--literal-pathspecs",
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--full-index",
  before && before !== path ? "-M" : "--no-renames",
  whole ? "-U1000000" : "-U3",
  ...range,
  "--",
  ...(before && before !== path ? [safePath(before)] : []),
  safePath(path),
];

// Preserve the original bytes, including CRLF and Git's missing-newline markers.
export function patchParts(raw) {
  const starts = [];
  const pattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  for (const match of raw.matchAll(pattern)) {
    const [, old, removed = "1", next, added = "1"] = match;
    starts.push({ at: match.index, old: Number(old), next: Number(next), removed: Number(removed), added: Number(added) });
  }
  const header = raw.slice(0, starts[0]?.at ?? raw.length);
  const oldBlob = /^index ([a-f0-9]+)\.\./m.exec(header)?.[1];
  const text = raw.endsWith("\n") && !raw.includes("\uFFFD") && (raw.match(/^diff --git /gm) ?? []).length === 1;
  const editable =
    text &&
    /^--- /m.test(header) &&
    /^\+\+\+ /m.test(header) &&
    !/^(?:new file|deleted file|old mode|new mode|rename |copy |similarity |index .* (?:160000|120000))/m.test(header);
  return { starts, header, editable, oldBlob: oid(oldBlob) && !/^0+$/.test(oldBlob) ? oldBlob : null };
}

export function hunkPatch(raw, number) {
  const { header, starts, editable } = patchParts(raw);
  if (!editable || !starts[number]) throw Error("Stage this file as a whole.");
  const patch = header + raw.slice(starts[number].at, starts[number + 1]?.at);
  if (patch.length > 30000) throw Error("This hunk is too large. Stage the whole file.");
  return patch;
}

const APPLY = 'printf "%s" "$1" | git -c apply.ignoreWhitespace=no apply --cached --whitespace=nowarn';

export async function applyHunk(git, shell, path, staged, shown, index) {
  const patch = hunkPatch(shown, index);
  const raw = await output(git, patches(staged ? ["--cached"] : [], path));
  if (raw !== shown) throw Error("The file changed. Refresh and review the patch again.");
  return shell(APPLY + (staged ? " --reverse -" : " -"), [patch]);
}

export function gapBefore(parts, i, shown = 0) {
  const h = parts.starts[i],
    prev = parts.starts[i - 1];
  if (!h || !parts.oldBlob) return null;
  const first = prev ? prev.old + prev.removed : 1;
  const end = h.old - shown;
  const count = Math.min(80, end - first);
  return count > 0 ? { from: end - count, to: end - 1, count } : null;
}

export const CONTEXT = 'git cat-file blob "$1" | LC_ALL=C sed -n "${2},${3}p;${3}q"';
export async function readContext(shell, blob, gap) {
  if (!oid(blob) || !gap || gap.count > 80) throw Error("No earlier context.");
  const r = await shell(CONTEXT, [blob, String(gap.from), String(gap.to)]);
  const lines = r.stdout.replace(/\n$/, "").split("\n");
  if (r.code || lines.length !== gap.count) throw Error("The original lines are unavailable.");
  return lines;
}

export function discardCommand(path) {
  safePath(path);
  return ["--literal-pathspecs", "stash", "push", "--include-untracked", "-m", "Discarded: " + path, "--", path];
}

export async function fileStamp(git, path) {
  const args = ["--literal-pathspecs", "ls-files", "-s", "-z", "--", safePath(path)];
  const index = await output(git, args);
  if (index && !/^100(?:644|755) /.test(index)) throw Error("Only regular files can be discarded.");
  if (!index) {
    const head = await output(git, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", path]);
    if (head) throw Error("A staged deletion has a replacement. Review it in the terminal.");
  }
  const hash = await git(["hash-object", "--no-filters", "--", path]);
  if (hash.code && !index) throw Error("The file is missing.");
  return index + "\0" + (hash.code ? "deleted" : hash.stdout);
}
