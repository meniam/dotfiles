// What Myazin's Sessions decides without Herdr, so it runs under node (tests/model.test.mjs):
// which sessions answer the filters and what's typed, the groups, the calendar, the argv that
// resumes one, and the space and terminal it belongs in.

// Icons from Herdr's program table: one-color glyphs drawn in a color, Codex's as a picture.
export const AGENTS = {
  claude: { name: "Claude Code", short: "Claude", icon: "icons/claude.svg" },
  codex: { name: "Codex", short: "Codex", icon: "icons/codex.svg", image: true },
  pi: { name: "pi", short: "Pi", icon: "icons/pi.svg" },
};

// The chips under the search box, three groups. Tab steps through the first.
export const SCOPES = ["all", "here", "open", "starred"];
export const AGENT_FILTERS = ["all", "claude", "codex", "pi"];

/** One session's name everywhere: its machine ("" here), agent and id. */
export const keyOf = (s) => `${s.machine ?? ""}:${s.agent}:${s.id}`;

/** The marks the person put on sessions: { favorites: {key: true}, names: {key: name} }. */
export const emptyMarks = () => ({ favorites: {}, names: {} });
export const starred = (s, marks) => Boolean(marks?.favorites?.[keyOf(s)]);
/** The name a session shows: the one given here (⌘R), else its own. */
export const titleOf = (s, marks) => marks?.names?.[keyOf(s)] || s.title;

/** Whether `cwd` is `folder` or inside it. */
export const inside = (cwd, folder) => Boolean(cwd && folder) && (cwd === folder || cwd.startsWith(folder.endsWith("/") ? folder : `${folder}/`));

/** A folder as people read it: ~ for home. */
export function tildePath(cwd, home) {
  if (!cwd) return "";
  return home && inside(cwd, home) ? `~${cwd.slice(home.replace(/\/$/, "").length)}` : cwd;
}

/** The sessions for the filters and a query: every word typed is somewhere in the name, the
 *  first or last prompt, the folder, the agent or the machine.
 *  scope: all, here (inside `here.folder` on `here.machine`), open (running), starred.
 *  agent: all or one. machine: all, "" (this computer) or a name. days: [from, to] day keys. */
export function search(sessions, query, f = {}) {
  const { scope = "all", agent = "all", machine = "all", here = null, marks = null, days = null } = f;
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter((s) => {
    if (agent !== "all" && s.agent !== agent) return false;
    if (machine !== "all" && (s.machine ?? "") !== machine) return false;
    if (scope === "here" && !(here && (s.machine ?? "") === (here.machine ?? "") && inside(s.cwd, here.folder))) return false;
    if (scope === "open" && !s.live) return false;
    if (scope === "starred" && !starred(s, marks)) return false;
    if (days && !(s.days ?? []).some((d) => d >= days[0] && d <= days[1])) return false;
    if (!words.length) return true;
    const text = `${titleOf(s, marks)} ${s.title} ${s.first ?? ""} ${s.last ?? ""} ${s.cwd} ${AGENTS[s.agent]?.name ?? s.agent} ${s.machine ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The last folder of a path: the project, as a row shows it. */
export const projectOf = (cwd) => String(cwd ?? "").replace(/\/+$/, "").split("/").pop() || "/";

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

/** Rows to draw: the starred sessions first, then a heading ("Today · 5") before each day's
 *  sessions, newest first. */
export function rowsOf(sessions, now, marks = null) {
  const rows = [];
  const stars = sessions.filter((s) => starred(s, marks));
  if (stars.length) {
    rows.push({ kind: "head", title: "Favorites", count: stars.length });
    for (const s of stars) rows.push({ kind: "session", session: s });
  }
  let label = null, head = null;
  for (const s of sessions) {
    if (stars.length && starred(s, marks)) continue;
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

/** The space a session belongs in, on its machine (null: this computer): the one whose folder
 *  holds its folder most closely. */
export function spaceFor(spaces, cwd, machine = null) {
  let best = null;
  for (const space of spaces ?? []) {
    if ((space.machine ?? null) !== (machine ?? null) || !space.folder || !inside(cwd, space.folder)) continue;
    if (!best || space.folder.length > best.folder.length) best = space;
  }
  return best;
}

/** The terminal a running session is in, on its machine: the one whose shell is the process or
 *  a parent of it. Another machine's addresses start with its name ("vps/t3"). */
export function terminalOf(terminals, live, machine = null) {
  if (!live?.chain?.length) return null;
  const chain = new Set(live.chain);
  const on = (t) => (String(t.address).includes("/") ? String(t.address).split("/")[0] : null) === (machine ?? null);
  return (terminals ?? []).find((t) => t.state !== "finished" && on(t) && chain.has(t.pid)) ?? null;
}
export const terminalFor = (terminals, live, machine = null) => terminalOf(terminals, live, machine)?.address ?? null;

// ── The calendar ─────────────────────────────────────────────────────────────

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

/** A local day as its key, "2026-12-17". */
export const dayOf = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export const todayKey = (now) => { const d = new Date(now); return dayOf(d.getFullYear(), d.getMonth(), d.getDate()); };

/** Six weeks from the Monday on or before the 1st: { key, day, inMonth }. */
export function monthGrid(year, month) {
  const first = new Date(year, month, 1);
  const back = (first.getDay() + 6) % 7;
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(year, month, 1 - back + i);
    cells.push({ key: dayOf(d.getFullYear(), d.getMonth(), d.getDate()), day: d.getDate(), inMonth: d.getMonth() === month });
  }
  return cells;
}

/** How many sessions were worked on each day. */
export function dayCounts(sessions) {
  const counts = new Map();
  for (const s of sessions) for (const d of s.days ?? []) counts.set(d, (counts.get(d) ?? 0) + 1);
  return counts;
}

/** A day's shade, 0 (none) to 4, against the busiest day shown. */
export const levelOf = (n, max) => (!n || !max ? 0 : Math.min(4, Math.max(1, Math.ceil((n / max) * 4))));

/** Two day keys as [from, to]. */
export const span = (a, b) => (a <= b ? [a, b] : [b, a]);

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

const SHORT_MONTHS = MONTHS.map((m) => m.slice(0, 3));
const hm = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;

/** A time as the details show it: "today 15:12", "yesterday 9:05", "12 Dec 15:12",
 *  "12 Dec 2025". */
export function when(ms, now) {
  if (!ms) return "";
  const d = new Date(ms);
  const day = startOfDay(ms), today = startOfDay(now);
  if (day === today) return `today ${hm(d)}`;
  if (day === today - DAY) return `yesterday ${hm(d)}`;
  const date = `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
  return d.getFullYear() === new Date(now).getFullYear() ? `${date} ${hm(d)}` : `${date} ${d.getFullYear()}`;
}

/** Days as a label: "17 Dec", "3–9 Dec", "28 Nov – 4 Dec". */
export function spanLabel([from, to]) {
  const parts = (k) => { const [y, m, d] = k.split("-").map(Number); return { y, m: m - 1, d }; };
  const a = parts(from), b = parts(to);
  if (from === to) return `${a.d} ${SHORT_MONTHS[a.m]}`;
  if (a.y === b.y && a.m === b.m) return `${a.d}–${b.d} ${SHORT_MONTHS[a.m]}`;
  return `${a.d} ${SHORT_MONTHS[a.m]} – ${b.d} ${SHORT_MONTHS[b.m]}`;
}

/** The projects sessions ran in: one per folder and machine, the latest first,
 *  { folder, machine, updated, count }. */
export function projectsOf(sessions) {
  const by = new Map();
  for (const s of sessions ?? []) {
    const key = `${s.machine ?? ""}\n${s.cwd}`;
    const p = by.get(key);
    if (p) { p.count++; p.updated = Math.max(p.updated, s.updated); }
    else by.set(key, { folder: s.cwd, machine: s.machine ?? null, updated: s.updated, count: 1 });
  }
  return [...by.values()].sort((a, b) => b.updated - a.updated);
}
