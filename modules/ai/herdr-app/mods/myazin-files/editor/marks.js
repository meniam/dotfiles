// Diff the in-memory buffer against HEAD, never a temporary copy on disk.
// Myers' frontier stores one x-coordinate per reachable diagonal. Yield at
// bounded intervals and fall back to a single range for wholesale rewrites.
const MAX_DISTANCE = 512;

function span(line, deleted, inserted) {
  return { line, count: inserted, kind: !inserted ? "removed" : deleted ? "changed" : "added" };
}

function backtrack(trace, x, y, start) {
  const changes = [];
  for (let d = trace.length - 1; d > 0; d--) {
    const k = x - y;
    const i = (d + k) / 2;
    const last = trace[d - 1];
    const insert = i === 0 || (i < d && last[i - 1] < last[i]);
    const old = insert ? last[i] : last[i - 1];
    const next = old - (insert ? k + 1 : k - 1);
    changes.push({ line: next + start, insert });
    x = old;
    y = next;
  }
  const hunks = [];
  let line,
    removed = 0,
    added = 0;
  for (const step of changes.reverse()) {
    if (line !== undefined && step.line !== line + added) {
      hunks.push(span(line, removed, added));
      removed = added = 0;
      line = undefined;
    }
    line ??= step.line;
    if (step.insert) added++;
    else removed++;
  }
  if (line !== undefined) hunks.push(span(line, removed, added));
  return hunks;
}

export async function compareLines(a, b, pause = async () => {}) {
  let start = 0,
    endA = a.length,
    endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    if (++start % 16384 === 0) await pause();
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    if (--endB % 16384 === 0) await pause();
  }
  const n = endA - start,
    m = endB - start;
  if (!n && !m) return [];
  if (!n || !m || Math.abs(n - m) > MAX_DISTANCE) return [span(start, n, m)];
  const trace = [new Int32Array(1)];
  let work = 0;
  for (let d = 1; d <= MAX_DISTANCE; d++) {
    const last = trace[d - 1],
      current = new Int32Array(d + 1);
    trace.push(current);
    for (let i = 0; i <= d; i++) {
      if (++work >= 4096) {
        work = 0;
        await pause();
      }
      let x = i === 0 || (i < d && last[i - 1] < last[i]) ? last[i] : last[i - 1] + 1;
      let y = x + d - 2 * i;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x++;
        y++;
        if (++work >= 8192) {
          work = 0;
          await pause();
        }
      }
      current[i] = x;
      if (x === n && y === m) return backtrack(trace, n, m, start);
    }
  }
  return [span(start, n, m)];
}

// Only resolve the blob again when the viewer's periodic Git check changes.
export async function headLines(file, git, previous) {
  const name = file.path.slice(file.path.lastIndexOf("/") + 1);
  const object = await git(["rev-parse", "--verify", "--quiet", "HEAD:./" + name]);
  const id = object.stdout.trim();
  if (object.code || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) return null;
  if (previous?.id === id) return previous;
  const size = await git(["cat-file", "-s", id]);
  if (size.code || !(Number(size.stdout) <= 1048576)) return null;
  const blob = await git(["cat-file", "blob", id]);
  if (blob.code || blob.stdout.includes("\0")) return null;
  return { id, lines: blob.stdout.split(/\r?\n/) };
}

// Lookup stays proportional to the number of changes, even for a newly
// added file with tens of thousands of lines.
export function markAt(hunks, index, lineCount) {
  let lo = 0,
    hi = hunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Math.min(hunks[mid].line, lineCount - 1) <= index) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return null;
  const h = hunks[lo - 1];
  if (!h.count) return Math.min(h.line, lineCount - 1) === index ? "removed" : null;
  return index < h.line + h.count ? h.kind : null;
}
