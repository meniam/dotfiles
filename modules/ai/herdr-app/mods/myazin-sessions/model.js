// What Myazin's Sessions decides without Herdr, so it runs under node (tests/model.test.mjs):
// which sessions answer what's typed, the day headings, the argv that resumes one, and the
// space it opens in.

// Icons from Herdr's program table: one-color glyphs drawn in a color, Codex's as a picture.
export const AGENTS = {
  claude: { name: "Claude Code", short: "Claude", icon: "icons/claude.svg" },
  codex: { name: "Codex", short: "Codex", icon: "icons/codex.svg", image: true },
  pi: { name: "pi", short: "Pi", icon: "icons/pi.svg" },
};

// The chips under the search box, in order; Tab steps through them.
export const FILTERS = ["all", "here", "claude", "codex", "pi"];
export const FILTER_LABELS = { all: "All", here: "This folder", claude: "Claude", codex: "Codex", pi: "Pi" };

/** Whether `cwd` is `folder` or inside it. */
export const inside = (cwd, folder) => Boolean(cwd && folder) && (cwd === folder || cwd.startsWith(folder.endsWith("/") ? folder : `${folder}/`));

/** A folder as people read it: ~ for home. */
export function tildePath(cwd, home) {
  if (!cwd) return "";
  return home && inside(cwd, home) ? `~${cwd.slice(home.replace(/\/$/, "").length)}` : cwd;
}

/** The sessions for a filter and a query: every word typed is somewhere in the title, the
 *  folder or the agent's name. `here`: the folder "This folder" means. */
export function search(sessions, query, filter = "all", here = null) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter((s) => {
    if (filter === "here" ? !inside(s.cwd, here) : filter !== "all" && s.agent !== filter) return false;
    if (!words.length) return true;
    const text = `${s.title} ${s.cwd} ${AGENTS[s.agent]?.name ?? s.agent}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const DAY = 86400000;
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** Which heading a time falls under. */
export function dayLabel(ms, now) {
  const today = startOfDay(now);
  if (ms >= today) return "Today";
  if (ms >= today - DAY) return "Yesterday";
  if (ms >= today - 6 * DAY) return "This week";
  if (ms >= today - 29 * DAY) return "This month";
  return "Earlier";
}

/** Rows to draw: a heading ("Today · 5") before each day's sessions, newest first. */
export function rowsOf(sessions, now) {
  const rows = [];
  let label = null, head = null;
  for (const s of sessions) {
    const l = dayLabel(s.updated, now);
    if (l !== label) {
      label = l;
      head = { kind: "head", title: l, count: 0 };
      rows.push(head);
    }
    head.count++;
    rows.push({ kind: "session", session: s });
  }
  return rows;
}

/** How long ago, short: "now", "5m", "3h", "2d". */
export function ago(ms, now) {
  if (!ms) return "";
  const m = Math.floor((now - ms) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
}

/** The argv that resumes a session: the agent's launch command (settings `launch`) and its
 *  own way of naming the session. */
export function resumeArgv(session, launch = {}) {
  const base = Array.isArray(launch[session.agent]) && launch[session.agent].length ? launch[session.agent] : [session.agent];
  if (session.agent === "claude") return [...base, "--resume", session.id];
  if (session.agent === "codex") return [base[0], "resume", session.id, ...base.slice(1)];
  if (session.agent === "pi") return [...base, "--session", session.id];
  return null;
}

/** The local space a session belongs in: the one whose folder holds its folder most closely. */
export function spaceFor(spaces, cwd) {
  let best = null;
  for (const space of spaces ?? []) {
    if (space.machine || !space.folder || !inside(cwd, space.folder)) continue;
    if (!best || space.folder.length > best.folder.length) best = space;
  }
  return best;
}

/** The terminal a running session is in: the one whose shell is the process or a parent of it. */
export function terminalFor(terminals, live) {
  if (!live?.chain?.length) return null;
  const chain = new Set(live.chain);
  return (terminals ?? []).find((t) => t.state !== "finished" && chain.has(t.pid))?.address ?? null;
}

/** The next row that isn't a heading, `step` rows away; stays at the ends. */
export function move(rows, at, step) {
  let i = at;
  for (let n = 0; n < Math.abs(step); n++) {
    let j = i + Math.sign(step);
    while (rows[j]?.kind === "head") j += Math.sign(step);
    if (!rows[j]) break;
    i = j;
  }
  return i;
}

/** The first session row, or 0. */
export const firstPick = (rows) => Math.max(0, rows.findIndex((r) => r.kind === "session"));
