// One porcelain-v2 scan supplies both the tree's marks and the panel's branch state.
export const statusArgs = ["status", "--porcelain=v2", "--branch", "-z", "--no-renames", "--untracked-files=all"];
export const oid = (s) => typeof s === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
export const stripEol = (text) => text.replace(/\r?\n$/, "");

export function decodeStatus(result) {
  if (result.code !== 0 || !result.stdout.startsWith("# branch.")) return result;
  const meta = { head: null, branch: null, upstream: null, ahead: 0, behind: 0, index: [], conflicts: false };
  const rows = [];
  if (!result.stdout.endsWith("\0")) throw Error("Incomplete Git status.");
  for (const record of result.stdout.split("\0")) {
    if (!record) continue;
    if (record.startsWith("# ")) {
      const [, key, value] = /^# (\S+) (.*)$/.exec(record) ?? [];
      if (key === "branch.oid") meta.head = oid(value) ? value : null;
      if (key === "branch.head") meta.branch = value === "(detached)" ? null : value;
      if (key === "branch.upstream") meta.upstream = value;
      if (key === "branch.ab") [meta.ahead, meta.behind] = value.split(" ").map((n) => Math.abs(Number(n)));
      continue;
    }
    if (record.startsWith("? ") || record.startsWith("! ")) {
      rows.push(record[0] + record);
      continue;
    }
    const count = record[0] === "u" ? 10 : 8;
    if (record[0] !== "1" && record[0] !== "u") throw Error("Unsupported Git status record.");
    const fields = record.split(" ", count);
    const path = record.slice(fields.join(" ").length + 1);
    const xy = fields[1].replace(/\./g, " ");
    if (record[0] === "u") meta.conflicts = true;
    if (xy[0] !== " ") meta.index.push([path, fields[4], fields[7]]);
    rows.push(xy + " " + path);
  }
  meta.index = JSON.stringify(meta.index);
  return { ...result, meta, stdout: rows.length ? rows.join("\0") + "\0" : "" };
}

export async function checkout(git) {
  const result = await git(["rev-parse", "--show-toplevel", "--absolute-git-dir", "--path-format=absolute", "--git-common-dir"]);
  if (result.code !== 0) return null;
  const parts = stripEol(result.stdout).split(/\r?\n/);
  if (parts.length !== 3 || parts.some((p) => !p || p.startsWith("--"))) throw Error("Cannot identify the Git checkout.");
  const [root, dir, common] = parts;
  return { root, dir, common };
}

export async function guard(git, shell, expected, options = {}) {
  if (!expected?.dir || !expected.meta) throw Error("Refresh the checkout before writing.");
  const at = await checkout(git);
  if (at?.root !== expected.root || at.dir !== expected.dir || at.common !== expected.common)
    throw Error("The checkout changed. Refresh and retry.");
  const [state, operation] = await Promise.all([
    git(statusArgs),
    shell(
      'for f in MERGE_HEAD REBASE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer BISECT_START index.lock; do if [ -e "$1/$f" ]; then echo "$f"; exit 1; fi; done; exit 0',
      [at.dir],
    ),
  ]);
  if (operation.code !== 0) throw Error("Another Git operation is in progress. Finish it in the terminal.");
  const current = decodeStatus(state).meta;
  const shown = expected.meta;
  if (!current || current.head !== shown.head || current.branch !== shown.branch || current.upstream !== shown.upstream)
    throw Error("HEAD, branch or upstream changed. Refresh and retry.");
  if (current.conflicts) throw Error("Resolve conflicts in the terminal first.");
  if (options.index && current.index !== shown.index) throw Error("Staged changes changed. Review the index again.");
  for (const [ref, hash] of options.refs ?? []) {
    if (!oid(hash) || !/^(?:refs\/|stash@\{\d+\}$)/.test(ref)) throw Error("Invalid reference.");
    const live = await git(["rev-parse", "--verify", "--end-of-options", ref]);
    if (live.code || live.stdout.trim() !== hash) throw Error(ref + " moved. Refresh and retry.");
  }
}

export function historyKey(meta, committed, sync, refs) {
  return JSON.stringify([meta?.head, meta?.branch, committed?.key, sync?.upstream, sync?.ahead, sync?.behind, refs]);
}
