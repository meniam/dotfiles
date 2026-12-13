import { appHome } from "herdr";
import { rmdir, unlink } from "fs/promises";
import { run } from "./shell.js";
import { oid } from "./snapshot.js";
import { safePath } from "./review.js";

const CACHE = "mods/myazin-files/.cache";
export const isPicture = (path) => /\.(png|jpe?g|gif|webp)$/i.test(path);
const limit = 8 * 1024 * 1024;

export async function releasePictures(doc) {
  if (!doc?.directory) return;
  for (const name of ["before", "after"]) await unlink(doc.directory + "/" + name + doc.ext).catch(() => {});
  await rmdir(doc.directory).catch(() => {});
}

// Resolve the two sides independently. Missing blobs represent additions or deletions.
export async function pictures(view, file, prior) {
  const { root, path, scope, commitRef: ref } = view;
  if (view.on) throw Error("Image comparison is available on the local machine.");
  const git = (args) => view.git(args, root, null);
  const old = safePath(ref?.before ?? path);
  safePath(path);
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  const head = view.snapshot?.meta?.head;
  const before =
    scope === "review"
      ? ref.from
      : scope === "history"
        ? ref.parent
        : scope === "commit"
          ? ref.hash + "^1"
          : scope === "committed"
            ? ref.base
            : scope === "staged"
              ? head
              : "";
  const after =
    scope === "review"
      ? ref.tip
      : ["history", "commit"].includes(scope)
        ? ref.hash
        : scope === "committed"
          ? head
          : scope === "staged"
            ? ""
            : null;
  const blob = async (rev, name) => {
    if (rev == null) return null;
    if (rev && !oid(rev.replace(/\^1$/, ""))) throw Error("Invalid image revision.");
    const r = await git(["rev-parse", "--verify", "--end-of-options", rev + ":" + name]);
    return r.code === 0 && oid(r.stdout.trim()) ? r.stdout.trim() : null;
  };
  const working = async () => {
    const r = await run(
      "sh",
      [
        "-c",
        'if [ ! -e "$1" ]; then exit 0; fi; [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -le "$2" ] && git hash-object --no-filters -- "$1"',
        "image",
        "./" + path,
        String(limit),
      ],
      { cwd: root },
    );
    if (r.code) throw Error("Select a regular image up to 8 MiB.");
    return r.stdout.trim() || null;
  };
  const [left, right] = await Promise.all([
    file.fresh ? null : blob(before, old),
    after === null ? working() : blob(after, path),
  ]);
  if (!left && !right) throw Error("No image versions are available.");
  const key = JSON.stringify([root, path, left, right]);
  if (prior?.key === key) return prior;
  const parent = appHome() + "/" + CACHE;
  const made = await run("sh", ["-c", 'mkdir -p "$1" && mktemp -d "$1/diff.XXXXXXXX"', "image", parent]);
  const directory = made.stdout.trimEnd();
  if (made.code || !directory.startsWith(parent + "/diff.")) throw Error("Cannot create the image preview.");
  const doc = { directory, key, ext };
  try {
    for (const [side, hash] of [
      ["before", left],
      ["after", right],
    ]) {
      if (!hash) continue;
      const dest = directory + "/" + side + ext;
      const script =
        side === "after" && after === null
          ? 'cp -- "$3" "$2" && [ "$(git hash-object --no-filters -- "$2")" = "$1" ]'
          : '[ "$(git cat-file -s "$1")" -le "$4" ] && git cat-file blob "$1" > "$2"';
      const out = await run("sh", ["-c", script, "image", hash, dest, "./" + path, String(limit)], { cwd: root });
      if (out.code) throw Error("Image unavailable, changed or larger than 8 MiB.");
      doc[side] = dest.slice(appHome().length + 1);
    }
    return doc;
  } catch (error) {
    await releasePictures(doc);
    throw error;
  }
}
