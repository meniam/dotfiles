// model.js: the usage history and what the dashboard shows of it. No Herdr calls, so the
// tests run it as it is.
//
// A collector run (collect.mjs) reports a machine's rows. A row is
// [input, output, cacheRead, cacheWrite, cost, replies, priced, unpricedTokens]: input is
// the uncached prompt, cost is USD summed over the `priced` replies that had a price.
//   days:  "<YYYY-MM-DD>|<agent>|<provider>|<model>|<project>"  (the collector's local day)
//   hours: "<epoch hour>|<agent>|<provider>|<model>|<project>"  (the last eight days)
// The collector keeps the share of deleted transcripts in its scan state; the history keeps
// each machine's days even when that state is lost: a day row is replaced only by a larger
// one.

import { L, language } from "./i18n.js";

export const HOUR = 3600e3;
export const DAY = 24 * HOUR;
export const RANGES = ["24h", "7d", "30d", "all"];
const SAMPLE_DAYS = 8;

export const tokensOf = (r) => (r ? r[0] + r[1] + r[2] + r[3] : 0);

export function emptyHistory() {
  return { v: 2, machines: {}, samples: {} };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isRow = (r) => Array.isArray(r) && r.length === 8 && r.every((x) => typeof x === "number" && Number.isFinite(x));
const rowsOf = (o) => (isObject(o) ? Object.fromEntries(Object.entries(o).filter(([, r]) => isRow(r))) : {});

// A history read from disk, or null when the text is not one: the caller decides whether
// starting afresh is safe. Bad parts are dropped, not fatal.
export function parseHistory(text) {
  let h;
  try {
    h = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (!isObject(h) || !isObject(h.machines)) return null;
  // An older format: its rows are read differently, start again (the scan state rebuilds it).
  if (h.v !== 2) return emptyHistory();
  const machines = {};
  for (const [name, m] of Object.entries(h.machines)) {
    if (!isObject(m)) continue;
    machines[name] = {
      ...m,
      days: rowsOf(m.days),
      hours: rowsOf(m.hours),
      sessions: Array.isArray(m.sessions) ? m.sessions.filter((x) => isObject(x) && typeof x.id === "string" && Number.isFinite(x.last) && Number.isFinite(x.tokens)) : [],
      limits: Array.isArray(m.limits) ? m.limits.filter((l) => isObject(l) && Array.isArray(l.windows)) : [],
      balances: Array.isArray(m.balances) ? m.balances.filter((b) => isObject(b) && isObject(b.balance)) : [],
      problems: Array.isArray(m.problems) ? m.problems.filter((x) => typeof x === "string") : [],
    };
  }
  const samples = {};
  for (const [k, v] of Object.entries(isObject(h.samples) ? h.samples : {})) if (Array.isArray(v)) samples[k] = v.filter((x) => Array.isArray(x) && x.length >= 2);
  return { v: 2, machines, samples };
}

// Where a limit's readings are kept: one series per machine, provider and window, so two
// machines on different accounts don't mix.
// An account's readings are kept apart; a reading without an account keeps the old key.
export const sampleKey = (machine, provider, w, account = "") => `${machine}|${provider}${account ? `@${account}` : ""}:${w.id}`;
export const accountKey = (x) => (typeof x?.account?.id === "string" ? x.account.id : "");

// Folds one collector run into the history. `machine` is "" for this computer.
export function mergeRun(h, machine, out, now = Date.now()) {
  const m = (h.machines[machine] ??= { days: {}, hours: {}, sessions: [] });
  for (const [key, row] of Object.entries(out.days ?? {})) {
    if (!isRow(row)) continue;
    const old = m.days[key];
    if (!old || tokensOf(row) >= tokensOf(old)) m.days[key] = row;
  }
  m.hours = {};
  for (const [key, row] of Object.entries(out.hours ?? {})) if (isRow(row)) m.hours[key] = row;
  // Sessions: the newest report of each, and those it no longer lists, for a year.
  const byId = new Map((m.sessions ?? []).map((s) => [s.id, s]));
  for (const s of out.sessions ?? []) if (s?.id) byId.set(s.id, s);
  const cutoff = now - 400 * DAY;
  m.sessions = [...byId.values()].filter((s) => s.last >= cutoff).sort((a, b) => b.last - a.last).slice(0, 5000);
  m.limits = Array.isArray(out.limits) ? out.limits : [];
  m.balances = Array.isArray(out.balances) ? out.balances : [];
  m.problems = Array.isArray(out.problems) ? out.problems.slice(0, 20) : [];
  Object.assign(m, { at: out.at ?? now, host: out.host ?? null, today: out.today ?? null, offset: out.offset ?? 0, node: out.node ?? null, ms: out.ms ?? 0, error: null });
  // The readings behind each limit, for the chart and for spotting a surge.
  for (const limit of m.limits)
    for (const w of limit.windows ?? []) {
      if (!Number.isFinite(w.pct)) continue;
      const series = (h.samples[sampleKey(machine, limit.provider, w, accountKey(limit))] ??= []);
      const at = limit.at ?? now;
      const last = series.at(-1);
      if (!last || (at > last[0] && (last[1] !== w.pct || at - last[0] > HOUR))) series.push([at, w.pct, w.resets ?? 0]);
    }
  for (const [key, series] of Object.entries(h.samples)) {
    const kept = series.filter((s) => s[0] >= now - SAMPLE_DAYS * DAY).slice(-2000);
    if (kept.length) h.samples[key] = kept;
    else delete h.samples[key];
  }
  return h;
}

// A machine that could not be read keeps its history and says why.
export function markFailed(h, machine, message, now = Date.now()) {
  const m = (h.machines[machine] ??= { days: {}, hours: {}, sessions: [] });
  m.error = message;
  m.failedAt = now;
  return h;
}

// ---------------------------------------------------------------- dates

// "2026-12-13" plus n days, by the calendar, whatever the time zone.
export function addDays(day, n) {
  const [y, mo, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d + n)).toISOString().slice(0, 10);
}

// This computer's day and its offset from UTC in minutes, as the local collector reported.
// The mod's own clock may not know the time zone, so the collector's word is the one used.
export function localClock(h, now = Date.now()) {
  const m = h.machines[""] ?? Object.values(h.machines)[0];
  const offset = m?.offset ?? 0;
  const today = new Date(now + offset * 60e3).toISOString().slice(0, 10);
  return { today, offset };
}

// The local wall-clock parts of a time, by the offset.
export function wall(ms, offset) {
  const d = new Date(ms + offset * 60e3);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}

// The start of a local day, as a time.
export const dayStart = (day, offset) => Date.parse(`${day}T00:00:00Z`) - offset * 60e3;

// ---------------------------------------------------------------- the dashboard's figures

function blank() {
  return { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, priced: 0, n: 0, unpriced: 0 };
}

function add(acc, r) {
  const t = tokensOf(r);
  acc.tokens += t;
  acc.input += r[0];
  acc.output += r[1];
  acc.cacheRead += r[2];
  acc.cacheWrite += r[3];
  acc.cost += r[4];
  acc.priced += r[6];
  acc.n += r[5];
  // Tokens without a price: the cost leaves them out.
  acc.unpriced += r[7];
}

// A short name per project folder: its own name, with as many parent folders as it takes
// to tell apart two that share it.
export function projectNames(paths) {
  const names = new Map();
  const split = paths.map((p) => [p, String(p || "").split("/").filter(Boolean)]);
  for (const [p, parts] of split) {
    if (!p) {
      names.set(p, L("(no folder)"));
      continue;
    }
    let depth = 1;
    const tail = (ps, d) => ps.slice(-d).join("/");
    while (depth < parts.length && split.some(([q, other]) => q !== p && tail(other, depth) === tail(parts, depth))) depth++;
    names.set(p, depth >= parts.length ? p : tail(parts, depth));
  }
  return names;
}

// What `range` covers: [from, to) as keys, the previous span of the same length, and the
// buckets of the bar chart.
export function span(range, h, now = Date.now()) {
  const { today, offset } = localClock(h, now);
  const nowHour = Math.floor(now / HOUR);
  if (range === "24h") {
    const hours = [];
    for (let i = 23; i >= 0; i--) hours.push(nowHour - i);
    return { kind: "hours", from: nowHour - 23, to: nowHour + 1, prevFrom: nowHour - 47, prevTo: nowHour - 23, buckets: hours.map((x) => ({ key: String(x), label: `${wall(x * HOUR, offset).h}` })), start: (nowHour - 23) * HOUR, offset, today };
  }
  const length = range === "7d" ? 7 : range === "30d" ? 30 : 0;
  if (length) {
    const from = addDays(today, -(length - 1));
    const days = [];
    for (let i = 0; i < length; i++) days.push(addDays(from, i));
    return { kind: "days", from, to: addDays(today, 1), prevFrom: addDays(from, -length), prevTo: from, buckets: days.map((d) => ({ key: d, label: d.slice(8) })), start: dayStart(from, offset), offset, today };
  }
  // All of it, a bar per month from the first one with usage.
  let first = today;
  for (const m of Object.values(h.machines)) for (const key of Object.keys(m.days ?? {})) if (key.slice(0, 10) < first) first = key.slice(0, 10);
  const months = [];
  for (let [y, mo] = first.split("-").map(Number); ; mo++) {
    if (mo > 12) {
      y++;
      mo = 1;
    }
    const key = `${y}-${String(mo).padStart(2, "0")}`;
    months.push(key);
    if (key >= today.slice(0, 7) || months.length > 240) break;
  }
  return { kind: "months", from: first, to: addDays(today, 1), prevFrom: null, prevTo: null, buckets: months.map((k) => ({ key: k, label: k.slice(5) })), start: dayStart(first, offset), offset, today };
}

// Everything the dashboard shows for a range, a project (its folder, or null for all) and
// the machines' rows.
export function select(h, { range = "7d", project = null, now = Date.now() } = {}) {
  const s = span(range, h, now);
  const total = blank();
  const prev = blank();
  const byAgent = {};
  const byProject = {};
  const byModel = {};
  const byMachine = {};
  const buckets = Object.fromEntries(s.buckets.map((b) => [b.key, {}]));
  const projects = new Set();
  const visit = (machine, key, row, inSpan, inPrev, bucket) => {
    const [, agent, provider, model, folder] = key.split("|");
    projects.add(folder);
    if (project !== null && folder !== project) return;
    if (inPrev) add(prev, row);
    if (!inSpan) return;
    add(total, row);
    add((byAgent[agent] ??= blank()), row);
    add((byProject[folder] ??= blank()), row);
    const mk = `${agent}|${provider}|${model}`;
    add((byModel[mk] ??= blank()), row);
    add((byMachine[machine] ??= blank()), row);
    const b = buckets[bucket];
    if (b) b[agent] = (b[agent] ?? 0) + tokensOf(row);
  };
  for (const [machine, m] of Object.entries(h.machines)) {
    if (s.kind === "hours") {
      for (const [key, row] of Object.entries(m.hours ?? {})) {
        const hour = Number(key.slice(0, key.indexOf("|")));
        visit(machine, key, row, hour >= s.from && hour < s.to, hour >= s.prevFrom && hour < s.prevTo, String(hour));
      }
    } else {
      for (const [key, row] of Object.entries(m.days ?? {})) {
        const day = key.slice(0, 10);
        const inSpan = day >= s.from && day < s.to;
        const inPrev = s.prevFrom !== null && day >= s.prevFrom && day < s.prevTo;
        visit(machine, key, row, inSpan, inPrev, s.kind === "months" ? day.slice(0, 7) : day);
      }
    }
  }
  const names = projectNames([...projects]);
  const sessions = [];
  for (const [machine, m] of Object.entries(h.machines))
    for (const x of m.sessions ?? []) if (x.last >= s.start && (project === null || (x.project ?? "") === project)) sessions.push({ ...x, machine });
  sessions.sort((a, b) => b.tokens - a.tokens);
  const sorted = (o) => Object.entries(o).sort((a, b) => b[1].tokens - a[1].tokens);
  return {
    span: s,
    total,
    prev: s.prevFrom === null ? null : prev,
    byAgent: sorted(byAgent),
    byProject: sorted(byProject).map(([folder, v]) => ({ folder, name: names.get(folder) ?? folder, ...v })),
    byModel: sorted(byModel).map(([key, v]) => {
      const [agent, provider, model] = key.split("|");
      return { agent, provider, model, ...v };
    }),
    byMachine: sorted(byMachine),
    bars: s.buckets.map((b) => ({ ...b, agents: buckets[b.key] })),
    sessions: sessions.slice(0, 12),
    names,
  };
}

// Daily tokens over the last year, for the calendar, with its busiest day and streaks.
export function year(h, { project = null, now = Date.now() } = {}) {
  const { today } = localClock(h, now);
  const perDay = {};
  for (const m of Object.values(h.machines))
    for (const [key, row] of Object.entries(m.days ?? {})) {
      if (project !== null && key.split("|")[4] !== project) continue;
      const day = key.slice(0, 10);
      perDay[day] = (perDay[day] ?? 0) + tokensOf(row);
    }
  // 53 weeks ending with this one, Monday first.
  const [y, mo, d] = today.split("-").map(Number);
  const weekday = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7;
  const first = addDays(today, -(52 * 7 + weekday));
  const days = [];
  for (let i = 0; ; i++) {
    const day = addDays(first, i);
    if (day > today) break;
    days.push({ day, tokens: perDay[day] ?? 0 });
  }
  let busiest = null;
  let active = 0;
  let longest = 0;
  let run = 0;
  for (const x of days) {
    if (x.tokens > 0) {
      active++;
      run++;
      longest = Math.max(longest, run);
      if (!busiest || x.tokens > busiest.tokens) busiest = x;
    } else run = 0;
  }
  return { days, busiest, active, longest, max: busiest?.tokens ?? 0, first };
}

// ---------------------------------------------------------------- limits

// Every limit across machines, newest reading per provider, account and window, and the
// balances, newest per provider and account. One account read on two machines counts once.
// Each provider and account is its own entry; windows carry their account.
export function limitsOf(h) {
  const best = new Map();
  const balances = new Map();
  for (const [machine, m] of Object.entries(h.machines)) {
    for (const limit of m.limits ?? [])
      for (const w of limit.windows ?? []) {
        const key = `${limit.provider}@${accountKey(limit)}:${w.id}`;
        const old = best.get(key);
        if (!old || (limit.at ?? 0) > (old.at ?? 0)) best.set(key, { provider: limit.provider, source: limit.source, plan: limit.plan ?? null, account: limit.account ?? null, at: limit.at, machine, ...w });
      }
    for (const b of m.balances ?? []) {
      const key = `${b.provider}@${accountKey(b)}`;
      const old = balances.get(key);
      if (!old || b.at > old.at) balances.set(key, { ...b, machine });
    }
  }
  const byProvider = new Map();
  for (const w of best.values()) {
    const key = `${w.provider}@${accountKey(w)}`;
    if (!byProvider.has(key)) byProvider.set(key, []);
    byProvider.get(key).push(w);
  }
  for (const ws of byProvider.values()) ws.sort((a, b) => a.length - b.length || (a.id === "fable") - (b.id === "fable"));
  return { providers: [...byProvider.values()].map((ws) => [ws[0].provider, ws]), balances: [...balances.values()] };
}

// The names the person gave accounts, { "<provider>@<account id>": name }, from their file.
export const accountId = (provider, account) => `${provider}@${account?.id ?? ""}`;
export function parseNames(text) {
  try {
    const all = JSON.parse(text);
    return Object.fromEntries(Object.entries(all && !Array.isArray(all) ? all : {}).filter(([k, v]) => k.includes("@") && typeof v === "string" && v.trim()));
  } catch {
    return {};
  }
}

// How a window may end: the share used against an even pace, where the present rate
// leads by the reset, and when the limit would run out.
//   kind: ok | tight | over | exhausted | waiting (the window reset; no reading since)
//         | idle (not started) | unknown (no reset time)
export function forecast(w, now = Date.now(), samples = []) {
  const stale = w.at ? now - w.at > 6 * HOUR : false;
  if (w.pct >= 100 && (!w.resets || w.resets > now)) return { kind: "exhausted", pct: 100, resets: w.resets ?? null, stale };
  // A window that starts with the first request (z.ai's five hours) has no reset until then.
  if (!w.resets && w.pct === 0) return { kind: "idle", pct: 0, stale };
  if (!w.resets || !w.length) return { kind: "unknown", pct: w.pct, stale };
  if (w.resets <= now) return { kind: "waiting", pct: 0, stale: true, resets: null };
  const start = w.resets - w.length;
  // The share was read at `at`: its rate is measured up to then, and the even pace is now.
  const at = Math.min(now, w.at ?? now);
  const elapsed = Math.max(0, at - start);
  const pace = Math.min(100, (Math.max(0, now - start) / w.length) * 100);
  // A rate measured over a few minutes says little: count at least a day of a week and a
  // fifth of a shorter window.
  const minimum = w.length >= 7 * DAY ? DAY : w.length / 5;
  const rate = w.pct / Math.max(elapsed, minimum);
  const projected = Math.min(999, w.pct + rate * (w.resets - at));
  let runsOut = rate > 0 && projected > 100 ? at + (100 - w.pct) / rate : null;
  // A surge: two points or more over the last 20 minutes or longer that would use the rest
  // within eight hours and before the reset.
  let surge = null;
  const recent = samples.filter((x) => x[2] === w.resets || !x[2]);
  if (recent.length >= 2) {
    const last = recent.at(-1);
    const back = [...recent].reverse().find((x) => last[0] - x[0] >= 20 * 60e3 && last[0] - x[0] <= 3 * HOUR);
    if (back && last[1] - back[1] >= 2) {
      const r = (last[1] - back[1]) / (last[0] - back[0]);
      const out = last[0] + (100 - last[1]) / r;
      if (out < w.resets && out - last[0] <= 8 * HOUR && out > now) surge = out;
    }
  }
  if (surge && (!runsOut || surge < runsOut)) runsOut = surge;
  // A run-out time already past says the reading is old, not that the limit is gone.
  if (runsOut && runsOut <= now) runsOut = now;
  const kind = runsOut ? "over" : projected > 85 ? "tight" : "ok";
  return { kind, pct: w.pct, pace, projected, runsOut, surge, resets: w.resets, stale };
}

// The most pressing window of a provider: one that runs out first, else the fullest.
export function urgent(windows, now = Date.now(), samplesOf = () => []) {
  let pick = null;
  for (const w of windows) {
    const f = forecast(w, now, samplesOf(w));
    const score = f.kind === "exhausted" ? 1e15 : f.runsOut ? 1e14 - f.runsOut / 1e3 : f.kind === "waiting" ? -1 : f.pct;
    if (!pick || score > pick.score) pick = { w, f, score };
  }
  return pick;
}

// How long a prepaid balance lasts at the last week's priced spend on that provider, on
// the machine that read the balance (the key is that machine's).
export function balanceForecast(h, provider, balance, now = Date.now(), machine = "", currency = "USD") {
  if (currency !== "USD") return { week: null, perDay: null, days: null };
  const { today } = localClock(h, now);
  const from = addDays(today, -6);
  let cost = 0;
  for (const [key, row] of Object.entries(h.machines[machine]?.days ?? {})) {
    const [day, , p] = key.split("|");
    if (p === provider && day >= from && day <= today) cost += row[4];
  }
  const perDay = cost / 7;
  return { week: cost, perDay, days: perDay > 0 ? balance / perDay : null };
}

// ---------------------------------------------------------------- words and numbers

// A number's text with the language's decimal mark: "4.7", in Russian "4,7".
export const fmtDecimal = (s) => (language() === "ru" ? s.replace(".", ",") : s);

export function fmtTokens(n) {
  if (!n) return "0";
  if (n >= 1e9) return L("{0}B", fmtDecimal((n / 1e9).toFixed(n >= 1e10 ? 0 : 1)));
  if (n >= 1e6) return L("{0}M", fmtDecimal((n / 1e6).toFixed(n >= 1e7 ? 0 : 1)));
  if (n >= 1e3) return L("{0}k", fmtDecimal((n / 1e3).toFixed(n >= 1e4 ? 0 : 1)));
  return String(Math.round(n));
}

export function fmtCost(n, approx = false) {
  if (n === null || n === undefined) return L("no price");
  const s = n >= 100 ? `$${group(n)}` : n >= 1 ? `$${fmtDecimal(n.toFixed(2))}` : n > 0 ? `$${fmtDecimal(n.toFixed(n >= 0.1 ? 2 : 3))}` : "$0";
  return approx ? `≈${s}` : s;
}

// 35273 as "35,273", in Russian with a no-break space, without locale support.
export const group = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, language() === "ru" ? "\u00a0" : ",");

export const fmtPct = (p) => `${p >= 10 || p === 0 ? Math.round(p) : fmtDecimal(p.toFixed(1))}%`;

const WEEKDAYS = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  ru: ["вс", "пн", "вт", "ср", "чт", "пт", "сб"],
};
const MONTHS = {
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  ru: ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"],
};
const monthDay = (mo, d) => (language() === "ru" ? `${d} ${MONTHS.ru[mo]}` : `${MONTHS.en[mo]} ${d}`);

// A moment ahead, the way you'd say it: "14:30", "Tue 14:30", "Dec 20",
// in Russian "в 14:30", "вт в 14:30", "20 дек". Rounded to the
// half hour when `round`.
export function fmtWhen(ms, now, offset, round = false) {
  if (!ms) return "";
  const t = round ? Math.round(ms / (30 * 60e3)) * 30 * 60e3 : ms;
  const w = wall(t, offset);
  const n = wall(now, offset);
  const clock = `${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;
  const hm = language() === "ru" ? `в ${clock}` : clock;
  const sameDay = w.y === n.y && w.mo === n.mo && w.d === n.d;
  if (sameDay) return hm;
  if (Math.abs(t - now) < 6 * DAY) return `${WEEKDAYS[language()][w.wd]} ${hm}`;
  return monthDay(w.mo, w.d);
}

export function fmtAgo(ms, now) {
  if (!ms) return L("never");
  const m = Math.floor((now - ms) / 60e3);
  if (m < 1) return L("just now");
  if (m < 60) return L("{0}m ago", m);
  const hr = Math.floor(m / 60);
  if (hr < 24) return L("{0}h ago", hr);
  return L("{0}d ago", Math.floor(hr / 24));
}

export function fmtSpan(ms) {
  const m = Math.max(0, Math.round(ms / 60e3));
  if (m < 60) return L("{0}m", m);
  const hr = Math.floor(m / 60);
  if (hr < 48) return `${L("{0}h", hr)} ${m % 60 ? L("{0}m", m % 60) : ""}`.trim();
  const d = Math.round(hr / 24);
  if (d < 60) return L("{0}d", d);
  if (d < 730) return L("{0} months", Math.round(d / 30));
  return L("{0} years", Math.round(d / 365));
}

export const fmtDay = (day) => {
  const [y, mo, d] = day.split("-").map(Number);
  const old = y !== new Date().getUTCFullYear();
  return `${monthDay(mo - 1, d)}${old ? (language() === "ru" ? ` ${y}` : `, ${y}`) : ""}`;
};
