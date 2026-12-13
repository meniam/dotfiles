import { oid } from "./snapshot.js";
import { commitFiles } from "./model.js";

export function safePath(path) {
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\0") ||
    path.split("/").some((part) => !part || part === "." || part === ".." || part === ".git")
  )
    throw Error("Invalid repository path.");
  return path;
}

export async function output(git, args) {
  const result = await git(args);
  if (result.code !== 0) throw Error(result.stderr?.trim() || "Git could not read this revision.");
  return result.stdout;
}

export async function resolve(git, ref) {
  if (!ref || (!/^(?:HEAD$|refs\/(?:heads|tags|remotes)\/)/.test(ref) && !oid(ref)))
    throw Error("Choose a branch, tag or commit.");
  const hash = (await output(git, ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])).trim();
  if (!oid(hash)) throw Error("Invalid commit ID.");
  return hash;
}

export async function references(git) {
  const raw = await output(git, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(objectname)%00%(HEAD)%00%(symref)",
    "refs/heads",
    "refs/remotes",
    "refs/tags",
  ]);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref, hash, mark, symbolic] = line.split("\0");
      const [, kind, ...parts] = ref.split("/");
      return { ref, kind, name: parts.join("/"), hash, current: mark === "*", symbolic };
    })
    .filter((r) => oid(r.hash) && !r.symbolic);
}

export const reviewKey = (on, root, base, tip) => "review.v1." + JSON.stringify([on ?? null, root, base, tip]);
export async function comparison(git, base, branch, bookmark, whole = false) {
  const [baseId, tip] = await Promise.all([resolve(git, base), resolve(git, branch)]);
  const fork = (await output(git, ["merge-base", baseId, tip])).trim();
  if (!oid(fork)) throw Error("These branches have no common ancestor.");
  let from = fork,
    notice = "";
  if (bookmark && !whole) {
    if (bookmark.fork === fork && oid(bookmark.tip) && !(await git(["merge-base", "--is-ancestor", bookmark.tip, tip])).code)
      from = bookmark.tip;
    else notice = "Branch history changed. Showing the whole branch.";
  }
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "-z"];
  const [stats, names, raw] = await Promise.all(
    ["--numstat", "--name-status", "--raw"].map((flag) => output(git, [...args, flag, "--no-abbrev", from, tip, "--"])),
  );
  if ([stats, names, raw].some((value) => value && !value.endsWith("\0"))) throw Error("The comparison is incomplete.");
  const signatures = new Map(),
    fields = raw.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) signatures.set(fields[i + 1], fields[i]);
  const files = commitFiles(stats, names).map((file) => ({ ...file, signature: signatures.get(file.path) }));
  if (files.some((file) => !file.signature)) throw Error("Incomplete comparison metadata.");
  return { base, branch, tip, fork, from, since: from !== fork, notice, files };
}

export function parseHistory(raw) {
  const fields = raw.split("\0");
  const steps = [];
  let i = 0;
  while (i < fields.length) {
    const hash = fields[i++];
    if (!hash) continue;
    if (!oid(hash)) throw Error("Incomplete file history.");
    const parent = fields[i++].split(" ")[0] || null;
    const at = Number(fields[i++]),
      author = fields[i++],
      subject = fields[i++];
    const status = (fields[i++] ?? "").trim();
    const before = fields[i++],
      renamed = /^[RC]/.test(status);
    const after = renamed ? fields[i++] : before;
    if (!after || !before || (parent && !oid(parent))) throw Error("Incomplete file history.");
    steps.push({ hash, parent, short: hash.slice(0, 9), subject, at, author, status: status[0], path: after, before });
  }
  return steps;
}

export async function fileHistory(git, path, start, count) {
  const tip = await resolve(git, start || "HEAD");
  const raw = await output(git, [
    "--literal-pathspecs",
    "log",
    "--follow",
    "--no-show-signature",
    "--no-color",
    "-M",
    "--name-status",
    "-z",
    "--format=%x00%H%x00%P%x00%at%x00%an%x00%s",
    "-n",
    String(count + 1),
    tip,
    "--",
    safePath(path),
  ]);
  const steps = parseHistory(raw);
  return { tip, steps: steps.slice(0, count), more: steps.length > count };
}

export function reviewText(range, notes) {
  return [
    range.branch + " vs " + range.base + " @ " + range.tip,
    ...notes.map((n) =>
      [
        n.path +
          " (" +
          n.side +
          " line " +
          n.line +
          ", " +
          n.tip.slice(0, 10) +
          ")" +
          (n.tip === range.tip ? "" : " [earlier revision]"),
        "> " + n.excerpt,
        n.text,
      ].join("\n"),
    ),
  ].join("\n\n");
}
