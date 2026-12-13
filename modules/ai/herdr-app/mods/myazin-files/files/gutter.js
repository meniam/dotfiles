// Recheck for external commits even when the file on disk did not change.
const RECHECK_MS = 15000;

// Share only completed small results. A pending task belongs to the viewer
// that spawned it and may never resolve if its tab closes.
const recent = new Map();
const keyOf = (file) => JSON.stringify([file.on ?? null, file.root, file.path]);

export function checkGutter(view, cx, text, reload, read, now = Date.now()) {
  const file = view.file;
  if (view.diffing === file) {
    view.nextGutter = { text, reload };
    return;
  }
  const previous = view.gutterCheck;
  if (previous?.file === file && previous.text === text && previous.reload === reload &&
      now >= previous.at && now - previous.at < RECHECK_MS) return;
  const key = keyOf(file);
  const known = recent.get(key);
  if (known && known.text === text && known.reload === reload && now >= known.at && now - known.at < 1500) {
    view.gutterCheck = { file, text, reload, at: known.at };
    view.scheduleMarks?.(cx);
    if (view.hunks !== known.hunks) {
      view.hunks = known.hunks;
      cx.notify();
    }
    return;
  }
  view.diffing = file;
  cx.spawn(async (cx) => {
    try {
      const result = await read(file, view.hunksFrom);
      if (view.closed || view.file !== file || !view.gutterOn || !result) return;
      const { hunks, diff } = result;
      view.hunksFrom = result;
      view.gutterCheck = { file, text, reload, at: now };
      view.scheduleMarks?.(cx);
      recent.delete(key);
      if (text.length <= 64000 && (diff?.length ?? 0) <= 64000) {
        recent.set(key, { text, reload, at: now, hunks });
        if (recent.size > 8) recent.delete(recent.keys().next().value);
      }
      if (view.hunks !== hunks && (view.hunks.length || hunks.length)) {
        view.hunks = hunks;
        cx.notify();
      }
    } finally {
      if (view.diffing === file) {
        view.diffing = null;
        const queued = view.nextGutter;
        view.nextGutter = null;
        if (queued && view.file === file && !view.closed && view.gutterOn)
          checkGutter(view, cx, queued.text, queued.reload, read);
      }
    }
  });
}
