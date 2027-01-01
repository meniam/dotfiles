// Myazin's Usage: what the coding agents used and how long the subscriptions' limits last.
//
// Two views of one mod:
//   - the dashboard (mod.open:myazin-usage, cmd-shift-u): limits with forecasts, tokens and
//     costs by agent, project, model, machine and session, a bar chart and the year;
//   - the sidebar widget ({"mod": "myazin-usage", "props": {"view": "widget"}}): one row per
//     limit or balance, and the one that runs out first.
//
// collect.mjs reads the agents' files (Claude Code, Codex, Pi, Qwen Code) on this computer
// and, through herdr-core, on the connected machines, and asks DeepSeek, z.ai and Qwen for the
// balance and quota. The history (data/myazin-usage-history.json) keeps each machine's days
// after the agents delete their transcripts. The collector's own scan state and Claude
// Code's quota (written by the statusline) live in ~/.cache/herdr-app/myazin-usage.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import * as fs from "fs/promises";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  machines,
  nextCommand,
  props,
  readTextFile,
  run,
  setShared,
  settings as appSettings,
  shared,
  theme,
  layoutOptions,
  window as appWindow,
} from "herdr";
import { loadSettings, duration } from "./settings.js";
import { displayNames, HIDE_NAMES } from "./privacy.js";
import { fieldBorder, fieldLine } from "./field.js";
import { L, problemText, setLanguage } from "./i18n.js";
import {
  DAY,
  RANGES,
  accountId,
  balanceForecast,
  emptyHistory,
  fmtAgo,
  fmtCost,
  fmtDay,
  fmtDecimal,
  fmtPct,
  fmtSpan,
  fmtTokens,
  fmtWhen,
  forecast,
  group,
  limitsOf,
  localClock,
  markFailed,
  mergeRun,
  parseHistory,
  parseNames,
  sampleKey,
  select,
  urgent,
  year,
} from "./model.js";

const MOD = "myazin-usage";
const COLLECT = `${appHome()}/mods/${MOD}/collect.mjs`;
const HISTORY = `${appHome()}/data/${MOD}-history.json`;
// The names given to accounts. In data/, not in mod.json: that one is in a repository.
const NAMES = `${appHome()}/data/${MOD}-accounts.json`;
// Every copy sees these: the history's revision (a copy that wrote it bumps it, the others
// read it again) and whether a scan is running.
const REV = `${MOD}.rev`;
const BUSY = `${MOD}.busy`;

const DEFAULTS = {
  language: "en",
  key: "cmd-shift-u",
  agents: { claude: true, codex: true, pi: true, qwen: true },
  online: { claude: true, deepseek: true, zai: true, qwen: true },
  machines: true,
  refresh: "5m",
  prices: "{}",
};

// The house scales (modules/ai/config/.config/herdr-app/mods/AGENTS.md).
const TEXT = { badge: 10, caption: 11, small: 12, tab: 12.8, body: 13 };
const RADIUS = { small: 4, control: 6, row: 7, panel: 10 };
const SPIN_MS = 900;

const AGENTS = {
  claude: { name: "Claude Code", icon: "icons/claude.svg", color: (t) => t.ansi3 },
  codex: { name: "Codex", icon: "icons/codex.svg", color: (t) => t.ansi4 },
  pi: { name: "Pi", icon: "icons/pi.svg", color: (t) => t.ansi5 },
  qwen: { name: "Qwen Code", icon: null, color: (t) => t.ansi6 },
};
const PROVIDERS = {
  anthropic: { name: "Claude", icon: "icons/claude.svg" },
  openai: { name: "Codex", icon: "icons/codex.svg" },
  zai: { name: "z.ai GLM", icon: null },
  deepseek: { name: "DeepSeek", icon: null },
  qwen: { name: "Qwen", icon: null },
  kimi: { name: "Kimi", icon: "icons/kimi.svg" },
};
const WINDOW_NAMES = { "5h": "5 hours", week: "Week", month: "Month", fable: "Fable" };
const RANGE_NAMES = { "24h": "24h", "7d": "7 days", "30d": "30 days", all: "All" };
// The account a row belongs to: the name the person gave it, else its email or the key's name;
// `short` keeps the part before "@" of an email. Hidden with the other names when names are hidden.
let givenNames = {};
const accountName = (r, short = false) => {
  const given = givenNames[accountId(r.provider, r.account)];
  if (given) return displayNames().name(given);
  const label = r.account?.label ?? (r.account?.id ? `…${r.account.id.slice(-4)}` : "");
  const shown = displayNames().name(label);
  return short ? shown.split("@")[0] : shown;
};
const agentOf = (id) => AGENTS[id] ?? { name: id, icon: null, color: (t) => t.dim };
const providerOf = (id) => PROVIDERS[id] ?? { name: id, icon: null };
const tint = (color, alpha) => (/^#[0-9a-f]{6}$/i.test(color ?? "") ? color + Math.round(alpha * 255).toString(16).padStart(2, "0") : color);
const hairline = () => fieldLine();
const icon = (name, size = 14) => svg(`mods/${MOD}/icons/${name}.svg`).size(size).flex_none();

// A balance in its own currency.
const money = (b) => (b.currency && b.currency !== "USD" ? `${fmtDecimal(Number(b.amount).toFixed(2))} ${b.currency}` : fmtCost(b.amount));

// The history on disk: a fresh one when there is none yet, null when it can't be read (a
// read error or broken JSON), so a refresh never writes over a history it couldn't read.
async function loadHistory() {
  let text = null;
  try {
    text = await fs.readFile(HISTORY, "utf8");
  } catch {
    // Missing, or unreadable: readTextFile tells them apart (null when absent).
    const again = await readTextFile(HISTORY).catch(() => undefined);
    if (again === null) return emptyHistory();
    if (typeof again !== "string") return null;
    text = again;
  }
  return parseHistory(text);
}

// The fill of an active item, as in myazin-files/views/ui.js.
function activeFill(t) {
  const hex = /^#([0-9a-f]{6})/i.exec(t.background ?? "")?.[1] ?? "000000";
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 128 ? "#7287fd33" : "#b4befe2e";
}

// A forecast's colour: green while it lasts, yellow when tight, red when it runs out.
function kindColor(t, kind) {
  return { ok: t.ansi2, tight: t.ansi3, over: t.ansi1, exhausted: t.ansi1 }[kind] ?? t.dim;
}

// Program icons in their own colours; Pi's is white on nothing, so it takes the text colour.
const OWN_COLOURS = new Set(["icons/claude.svg", "icons/codex.svg", "icons/kimi.svg"]);

// A mark for an agent or provider: its program icon, else a dot of its colour.
function mark(path, color, size = 12) {
  if (path && OWN_COLOURS.has(path)) return image(path).size(size).flex_none();
  return path ? svg(path).size(size).flex_none().text_color(color) : div().size(size).flex_none().flex().items_center().justify_center().child(div().size(7).rounded_full().bg(color));
}

export default class Usage extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.widget = p.view === "widget";
    this.overlay = p.overlay ?? null;
    this.range = RANGES.includes(localStorage.getItem("range")) ? localStorage.getItem("range") : "7d";
    this.project = null;
    this.history = emptyHistory();
    this.rev = null;
    this.settings = DEFAULTS;
    this.problems = [];
    this.lastRun = 0;
    this.hoverBar = null;
    this.hoverCostDay = null;
    this.hoverRow = null;
    this.keys = cx.focus_handle();
    this.naming = null; // The account being named, as accountId() has it.
    if (!this.widget) {
      this.nameInput = InputState.new({ placeholder: "" });
      this.nameInput.on("submit", (_e, cx) => this.saveName(cx));
    }
    // Which copy holds the scan (BUSY).
    this.id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (checking()) return;
    if (!this.widget) cx.timer.after(50, () => this.keys.focus());
    cx.spawn(async (cx) => {
      await this.readSettings();
      await this.readHistory();
      cx.notify();
      // The dashboard always looks again when it opens; the widget when its data is old.
      const newest = Math.max(0, ...Object.values(this.history.machines).map((m) => m.at ?? 0));
      if (!this.widget || Date.now() - newest >= this.interval()) this.refresh(cx);
    });
    // Data, not animation: a check every half minute whether a scan is due, and whether
    // another copy wrote the history.
    cx.timer.every(30000, (cx) => this.tick(cx));
    cx.timer.every(3000, (cx) => {
      if (shared(REV) !== this.rev) cx.spawn(async (cx) => {
        await this.readHistory();
        cx.notify();
      });
    });
    // Commands: myazin-usage.refresh, .day, .week, .month, .all, .names (key bindings and
    // the palette reach shown copies).
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") this.refresh(cx, true);
        else if (c === "names") setShared(HIDE_NAMES, !shared(HIDE_NAMES));
        else if ({ day: 1, week: 1, month: 1, all: 1 }[c]) this.setRange({ day: "24h", week: "7d", month: "30d", all: "all" }[c]);
        else if (c === "focus" && !this.widget) this.keys.focus();
        cx.notify();
      }
    });
  }

  interval() {
    return duration(this.settings.refresh, 300000);
  }

  async readSettings() {
    const { settings, problems } = await loadSettings(MOD, DEFAULTS);
    this.settings = settings;
    setLanguage(settings.language);
    this.problems = problems;
    try {
      const prices = JSON.parse(settings.prices || "{}");
      this.prices = prices && typeof prices === "object" && !Array.isArray(prices) ? JSON.stringify(prices) : "{}";
    } catch {
      this.prices = "{}";
      this.problems.push("prices is not valid JSON");
    }
  }

  async readHistory() {
    this.rev = shared(REV) ?? null;
    const h = await loadHistory();
    if (h) this.history = h;
    givenNames = parseNames(await readTextFile(NAMES).catch(() => null));
  }

  startNaming(r, cx) {
    this.naming = accountId(r.provider, r.account);
    this.nameInput.set_value(givenNames[this.naming] ?? accountName(r));
    this.nameInput.focus();
    cx.notify();
  }

  // An empty name, or the account's own, takes the given one away.
  saveName(cx) {
    const key = this.naming;
    const name = this.nameInput.value().replace(/\s+/g, " ").trim();
    const own = this.limitRows(Date.now()).find((r) => accountId(r.provider, r.account) === key)?.account?.label;
    this.stopNaming(cx);
    if (!key) return;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(NAMES);
        if (text) JSON.parse(text); // A file that can't be read is never written over.
        const names = parseNames(text);
        if (name && name !== own) names[key] = name;
        else delete names[key];
        await fs.writeFile(NAMES, JSON.stringify(names, null, 2) + "\n");
        givenNames = names;
        this.rev = Date.now();
        setShared(REV, this.rev);
      } catch {
        this.problems = [...this.problems, `${NAMES} could not be read; it was left as it is`];
      }
      cx.notify();
    });
  }

  stopNaming(cx) {
    this.naming = null;
    this.keys.focus();
    cx.notify();
  }

  // The account on a card: a click names it, and then it's a field.
  accountLabel(t, r) {
    const key = accountId(r.provider, r.account);
    if (this.naming === key)
      return h_flex().w(200).h(22).px(6).items_center().rounded(RADIUS.row).border(fieldLine()).border_color(fieldBorder(t, true))
        .child(Input.new(this.nameInput).flex_1().h_full().text_size(TEXT.small).text_color(t.foreground));
    const label = div().id(`usage-account-${key}`).min_w(0).truncate().text_size(TEXT.small).text_color(t.muted).child(accountName(r));
    // A hidden name must not turn up in the field.
    if (displayNames().hidden) return label;
    return label.cursor_pointer().hover((s) => s.text_color(t.foreground))
      .tooltip(r.account?.label && givenNames[key] ? L("{0} · click to rename", r.account.label) : L("Click to rename"))
      .on_click((_e, cx) => this.startNaming(r, cx));
  }

  // Runs when the window is in front and the last scan is older than the interval. The
  // widget keeps the data fresh; an open dashboard does too.
  tick(cx) {
    const w = appWindow();
    if (w && (w.visible === false || w.active === false)) return;
    // A widget the layout option hid keeps running: it stops reading until shown again.
    if (this.widget && layoutOptions().usage_widget === false) return;
    const newest = Math.max(this.lastRun, ...Object.values(this.history.machines).map((m) => m.at ?? 0));
    if (Date.now() - newest >= this.interval()) this.refresh(cx);
  }

  setRange(range) {
    this.range = range;
    localStorage.setItem("range", range);
  }

  args() {
    const on = (o) => Object.entries(o).filter(([, v]) => v).map(([k]) => k).join(",");
    return ["--agents", on(this.settings.agents) || "none", "--prices", this.prices ?? "{}"];
  }

  // One scan on every machine: here, then each connected machine, one after another so a
  // slow one doesn't hold the others' results. One copy scans at a time: another copy's
  // scan, younger than two minutes, is waited for (its result arrives through REV). An
  // older one was left by a copy that died; the collector's own lock keeps two apart.
  // `force` only skips the interval.
  refresh(cx, _force = false) {
    if (this.busy) return;
    const other = shared(BUSY);
    if (other?.owner && other.owner !== this.id && Date.now() - other.at < 120000) return;
    this.busy = true;
    this.lastRun = Date.now();
    setShared(BUSY, { owner: this.id, at: Date.now() });
    cx.notify();
    cx.spawn(async (cx) => {
      const results = [];
      try {
        await this.readSettings();
        const online = Object.entries(this.settings.online).filter(([, v]) => v).map(([k]) => k).join(",");
        results.push(["", await this.collect(null, [...this.args(), "--online", online])]);
        const tz = results[0][1]?.out?.tz;
        if (this.settings.machines) {
          let source = null;
          for (const m of machines()) {
            if (!m.name || m.layout !== "ready") continue;
            source ??= (await readTextFile(COLLECT))?.replace(/^#!.*\n/, "") ?? null;
            if (!source) break;
            results.push([m.name, await this.collect(m.name, [...this.args(), ...(tz ? ["--tz", tz] : [])], source)]);
          }
        }
        // Fold into the history on disk; one that can't be read is never written over.
        const h = await loadHistory();
        if (!h) throw new Error(`${HISTORY} could not be read; it was left as it is`);
        for (const [machine, r] of results) {
          if (r.ok) mergeRun(h, machine, r.out);
          else markFailed(h, machine, r.error);
        }
        await fs.writeFile(HISTORY, JSON.stringify(h));
        this.history = h;
        this.rev = Date.now();
        setShared(REV, this.rev);
      } catch (e) {
        this.problems = [...this.problems, String(e?.message ?? e)];
      } finally {
        this.busy = false;
        if (shared(BUSY)?.owner === this.id) setShared(BUSY, null);
        cx.notify();
      }
    });
  }

  // Closing cancels a scan before its `finally`: without this, every other copy would wait
  // for a scan nobody finishes.
  close() {
    if (shared(BUSY)?.owner === this.id) setShared(BUSY, null);
  }

  // Runs the collector on a machine (null: here) and reads its JSON.
  async collect(machine, args, source = null) {
    try {
      const r = machine
        ? await exec("node", ["--input-type=module", "-e", source, "--", ...args], { on: machine, timeout: 600000 })
        : await exec("node", [COLLECT, ...args], { timeout: 600000 });
      let out = null;
      try {
        out = JSON.parse(r.stdout);
      } catch {}
      if (!out) return { ok: false, error: (r.stderr || r.stdout || `node exited with ${r.code}`).trim().split("\n").slice(-3).join(" ") };
      if (out.error) return { ok: false, error: out.error };
      return { ok: true, out };
    } catch (e) {
      const message = String(e?.message ?? e);
      return { ok: false, error: /not found|ENOENT|No such file/i.test(message) ? "Node.js is not installed there (Node 26 is expected)." : message };
    }
  }

  openDashboard() {
    run("mod.open", { name: MOD });
  }

  openSettings() {
    if (this.overlay) closeOverlay(this.overlay);
    run("mod.open", { name: "myazin-settings" });
  }

  // ---------------------------------------------------------------- render

  render(cx) {
    return this.widget ? this.renderWidget(cx) : this.renderDashboard(cx);
  }

  samplesOf(provider, w) {
    return this.history.samples?.[sampleKey(w.machine ?? "", provider, w, w.account?.id ?? "")] ?? [];
  }

  // The rows the widget and the dashboard's limits share: each provider's windows, or its
  // balance.
  limitRows(now) {
    const { providers, balances } = limitsOf(this.history);
    const rowOf = (provider, account) => ({ provider, account, key: `${provider}@${account?.id ?? ""}` });
    const rows = providers.map(([provider, windows]) => {
      const pick = urgent(windows, now, (w) => this.samplesOf(provider, w));
      return { ...rowOf(provider, windows[0].account ?? null), windows, pick };
    });
    for (const b of balances) {
      const forecast = balanceForecast(this.history, b.provider, b.balance.amount, now, b.machine ?? "", b.balance.currency ?? "USD");
      // The provider's own daily cost, when it came, is the better measure of the rate.
      const days = Array.isArray(b.daily?.days) && b.daily.currency === (b.balance.currency ?? "USD") ? b.daily.days.slice(-7) : null;
      if (days?.length === 7) {
        const week = days.reduce((a, d) => a + Object.values(d.models ?? {}).reduce((x, v) => x + v, 0), 0);
        Object.assign(forecast, { week, days: week > 0 ? b.balance.amount / (week / 7) : null });
      }
      rows.push({ ...rowOf(b.provider, b.account ?? null), balance: b, ...forecast });
    }
    const order = ["anthropic", "openai", "zai", "qwen", "deepseek", "kimi"];
    return rows.sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider) || accountName(a).localeCompare(accountName(b)));
  }

  // ---------------------------------------------------------------- the widget

  renderWidget(_cx) {
    const t = theme();
    const now = Date.now();
    const { offset } = localClock(this.history, now);
    const rows = this.limitRows(now);
    const hovered = rows.find((r) => r.key === this.hoverRow);
    const footer = this.widgetFooter(hovered ? [hovered] : rows, now, offset, Boolean(hovered));
    return v_flex()
      .id("usage-widget")
      .size_full()
      .px(12)
      .py(6)
      .gap(2)
      .text_size(TEXT.small)
      .text_color(t.muted)
      .cursor_pointer()
      .on_click(() => this.openDashboard())
      .when(!rows.length, (el) =>
        el.child(
          h_flex()
            .h(20)
            .gap(6)
            .items_center()
            .child(div().flex_1().truncate().text_color(t.dim).child(this.busy ? L("Reading usage…") : L("No limits yet.")))
            .child(this.widgetRefresh(t)),
        ),
      )
      .children(rows.map((r) => this.widgetRow(t, r, now)))
      .when(rows.length > 0, (el) =>
        el.child(
          h_flex()
            .h(20)
            .flex_none()
            .gap(6)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(footer.color).child(footer.text))
            .child(this.widgetRefresh(t)),
        ),
      );
  }

  widgetRefresh(t) {
    return div()
      .id("usage-widget-refresh")
      .size(18)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(RADIUS.control)
      .text_color(t.dim)
      .tooltip(L("Refresh"))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.refresh(cx, true);
      })
      .child(this.busy ? icon("refresh", 12).spin(SPIN_MS) : icon("refresh", 12));
  }

  widgetRow(t, r, now) {
    const p = providerOf(r.provider);
    let pct = null;
    let color = t.dim;
    let value = "";
    let stale = false;
    if (r.balance) {
      value = money(r.balance.balance);
      color = r.days !== null && r.days < 7 ? t.ansi1 : r.days !== null && r.days < 30 ? t.ansi3 : t.muted;
      stale = now - r.balance.at > 6 * 3600e3;
    } else if (r.pick) {
      const f = r.pick.f;
      pct = f.kind === "waiting" ? 0 : f.pct;
      color = kindColor(t, f.kind);
      value = f.kind === "waiting" ? "—" : fmtPct(f.pct);
      stale = f.stale;
    }
    return h_flex()
      .id(`usage-row-${r.key}`)
      .h(20)
      .flex_none()
      .gap(6)
      .items_center()
      .when(stale, (el) => el.opacity(0.55))
      .on_hover((on, cx) => {
        this.hoverRow = on ? r.key : this.hoverRow === r.key ? null : this.hoverRow;
        cx.notify();
      })
      .child(mark(p.icon, t.muted, 12))
      .child(div().w(62).flex_none().truncate().child(r.account ? accountName(r, true) : p.name))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .h(4)
          .rounded_full()
          .bg(t.hover)
          .overflow_hidden()
          .when(pct !== null, (el) => el.child(div().h_full().w(`${Math.max(0, Math.min(100, pct))}%`).rounded_full().bg(color)))
          .when(pct === null && r.balance, (el) => el.opacity(0)),
      )
      .child(div().w(46).flex_none().text_right().text_size(TEXT.caption).text_color(pct === null ? t.muted : color).child(value));
  }

  // One line under the rows: what runs out first, when it's back, or that all will last.
  widgetFooter(rows, now, offset, single) {
    const t = theme();
    const limited = rows.filter((r) => r.pick);
    const out = limited.filter((r) => r.pick.f.runsOut && !r.pick.f.stale).sort((a, b) => a.pick.f.runsOut - b.pick.f.runsOut)[0];
    const gone = limited.find((r) => r.pick.f.kind === "exhausted");
    const name = (r) => (r.account ? `${providerOf(r.provider).name} ${accountName(r, true)}` : providerOf(r.provider).name);
    if (gone) return { text: L("{0} is out until {1}", name(gone), fmtWhen(gone.pick.f.resets, now, offset)), color: t.ansi1 };
    if (out) return { text: L("{0} may run out {1}", name(out), fmtWhen(out.pick.f.runsOut, now, offset, true)), color: kindColor(t, "over") };
    if (single && rows[0]) {
      const r = rows[0];
      if (r.balance) return { text: r.days !== null ? L("{0} in 7 days · lasts ~{1}", fmtCost(r.week), fmtSpan(r.days * DAY)) : r.week === null ? L("Balance only") : L("No priced spend in 7 days"), color: t.dim };
      const f = r.pick.f;
      if (f.kind === "waiting") return { text: L("Awaiting a reading"), color: t.dim };
      return { text: L("Resets {0} · on pace for {1}", fmtWhen(f.resets, now, offset), fmtPct(Math.min(100, f.projected ?? f.pct))), color: t.dim };
    }
    // Only fresh readings with a forecast may say a limit will last.
    const fresh = limited.filter((r) => !r.pick.f.stale && (r.pick.f.kind === "ok" || r.pick.f.kind === "tight"));
    if (!fresh.length) return { text: this.busy ? L("Reading usage…") : L("Awaiting fresh readings"), color: t.dim };
    return { text: fresh.length > 1 ? L("All will last") : L("{0} will last", name(fresh[0])), color: t.dim };
  }

  // ---------------------------------------------------------------- the dashboard

  renderDashboard(cx) {
    const t = theme();
    const now = Date.now();
    const names = displayNames();
    const data = select(this.history, { range: this.range, project: this.project, now });
    const clock = localClock(this.history, now);
    return v_flex()
      .id("usage-root")
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .track_focus(this.keys)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(this.header(t, now, names, data))
      .child(
        v_flex()
          .id("usage-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(16)
          .pt(6)
          .pb(16)
          .gap(18)
          .child(this.limitsSection(t, now, clock.offset))
          .child(this.totalsSection(t, data))
          .child(this.barsSection(t, data, clock.offset))
          .child(
            h_flex()
              .gap(16)
              .items_start()
              .child(this.projectsSection(t, data, names).flex_1().min_w(0))
              .child(this.modelsSection(t, data).flex_1().min_w(0)),
          )
          .child(this.sessionsSection(t, data, names, now))
          .child(this.machinesSection(t, data, now))
          .child(this.yearSection(t, names))
          .when(this.problems.length > 0, (el) => el.child(this.problemsSection(t))),
      );
  }

  onKey(e, cx) {
    const k = e.keystroke;
    // Typing a name: only Esc is ours, and it leaves the dashboard open.
    if (this.naming) {
      if (k !== "escape") return;
      this.stopNaming(cx);
      return cx.stop_propagation();
    }
    if (k === "1" || k === "2" || k === "3" || k === "4") this.setRange(RANGES[Number(k) - 1]);
    else if (k === "r") this.refresh(cx, true);
    else if (k === "h") setShared(HIDE_NAMES, !shared(HIDE_NAMES));
    else if (k === "backspace" && this.project !== null) this.project = null;
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  header(t, now, names, data) {
    const machinesNow = Object.keys(this.history.machines).length;
    const newest = Math.max(0, ...Object.values(this.history.machines).map((m) => m.at ?? 0));
    const info = this.busy ? L("Reading usage…") : `${L("Updated {0}", fmtAgo(newest, now))}${machinesNow > 1 ? ` · ${L("{0} machines", machinesNow)}` : ""}`;
    return h_flex()
      .h(46)
      .flex_none()
      .px(16)
      .gap(10)
      .items_center()
      .border_b(hairline())
      .border_color(t.border)
      .child(div().text_size(TEXT.body).font_semibold().child(L("Usage")))
      .child(div().text_size(TEXT.small).text_color(t.dim).truncate().child(info))
      .when(this.project !== null, (el) =>
        el.child(
          h_flex()
            .id("usage-project-chip")
            .h(22)
            .px(8)
            .gap(5)
            .items_center()
            .rounded(RADIUS.control)
            .bg(activeFill(t))
            .text_size(TEXT.caption)
            .cursor_pointer()
            .tooltip(L("Show all projects (Backspace)"))
            .on_click((_e, cx) => {
              this.project = null;
              cx.notify();
            })
            .child(div().truncate().max_w(200).child(names.name(data.names.get(this.project) ?? this.project)))
            .child(icon("close", 11).text_color(t.muted)),
        ),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(2)
          .children(
            RANGES.map((r, i) =>
              div()
                .id(`usage-range-${r}`)
                .h(22)
                .px(8)
                .flex()
                .items_center()
                .rounded(RADIUS.control)
                .text_size(TEXT.caption)
                .cursor_pointer()
                .tooltip(`${L(RANGE_NAMES[r])} (${i + 1})`)
                .text_color(this.range === r ? t.foreground : t.dim)
                .when(this.range === r, (el) => el.bg(activeFill(t)))
                .hover((s) => s.bg(this.range === r ? activeFill(t) : t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.setRange(r);
                  cx.notify();
                })
                .child(L(RANGE_NAMES[r])),
            ),
          ),
      )
      .child(this.iconButton(t, "usage-refresh", "refresh", L("Refresh (r)"), (cx) => this.refresh(cx, true), this.busy))
      .child(this.iconButton(t, "usage-settings", "settings", L("Settings"), () => this.openSettings()));
  }

  iconButton(t, id, name, label, onClick, spinning = false) {
    return div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(RADIUS.control)
      .text_color(t.dim)
      .tooltip(label)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick(cx);
      })
      .child(spinning ? icon(name, 15).spin(SPIN_MS) : icon(name, 15));
  }

  groupTitle(t, title, count = null, extra = null) {
    return h_flex()
      .h(30)
      .flex_none()
      .gap(6)
      .items_center()
      .text_size(TEXT.small)
      .text_color(t.muted)
      .child(div().font_medium().child(title))
      .when(count !== null, (el) => el.child(div().text_color(t.dim).child(`· ${count}`)))
      .child(div().flex_1())
      .when(Boolean(extra), (el) => el.child(extra));
  }

  card(t) {
    return v_flex().p(12).gap(8).rounded(RADIUS.row).border(hairline()).border_color(t.border);
  }

  // ---------------------------------------------------------------- limits

  limitsSection(t, now, offset) {
    const rows = this.limitRows(now);
    const errors = Object.values(this.history.machines).flatMap((m) => m.problems ?? []).filter((p) => /^(deepseek|zai|qwen)\b/.test(p));
    const hasClaude = rows.some((r) => r.provider === "anthropic");
    const cardOf = (r) => this.limitCard(t, r, now, offset);
    // The agents' own subscriptions (Claude, Codex) on the left, the other providers on the
    // right; when one side is empty, the cards alternate. Prepaid balances, with their cost
    // chart, take the full width below.
    const own = (r) => r.provider === "anthropic" || r.provider === "openai";
    const quotas = rows.filter((r) => !r.balance);
    const wide = rows.filter((r) => r.balance).map((r) => this.balanceCard(t, r, now));
    let left = quotas.filter(own).map(cardOf);
    let right = quotas.filter((r) => !own(r)).map(cardOf);
    if (!hasClaude && this.settings.agents.claude) left.unshift(this.claudeSetupCard(t));
    for (const e of errors) right.push(this.card(t).child(div().text_size(TEXT.small).text_color(t.ansi1).child(`${problemText(e)}.`)));
    if (!left.length || !right.length) {
      const cards = [...left, ...right];
      if (!cards.length && !wide.length) cards.push(this.card(t).child(div().text_size(TEXT.small).text_color(t.dim).child(this.busy ? L("Reading usage…") : L("No limits reported yet."))));
      left = cards.filter((_, i) => i % 2 === 0);
      right = cards.filter((_, i) => i % 2 === 1);
    }
    return v_flex()
      .child(this.groupTitle(t, L("Limits"), rows.length))
      .child(h_flex().gap(12).items_start().child(v_flex().flex_1().min_w(0).gap(12).children(left)).child(v_flex().flex_1().min_w(0).gap(12).children(right)))
      .when(wide.length > 0, (el) => el.child(v_flex().mt(12).gap(12).children(wide)));
  }

  claudeSetupCard(t) {
    return this.card(t)
      .child(h_flex().gap(8).items_center().child(mark(PROVIDERS.anthropic.icon, t.muted, 14)).child(div().font_medium().child("Claude")))
      .child(
        div()
          .text_size(TEXT.small)
          .text_color(t.dim)
          .whitespace_normal()
          .child(L("No reading yet. Claude Code's statusline saves the five-hour and weekly limits to ~/.cache/herdr-app/myazin-usage/claude-quota.json after its next reply.")),
      );
  }

  limitCard(t, r, now, offset) {
    const p = providerOf(r.provider);
    const first = r.windows[0];
    const at = Math.max(...r.windows.map((w) => w.at ?? 0));
    const stale = now - at > 6 * 3600e3;
    return this.card(t)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(mark(p.icon, t.muted, 14))
          .child(div().font_medium().child(p.name))
          .when(Boolean(r.account), (el) => el.child(this.accountLabel(t, r)))
          .when(Boolean(first.plan), (el) => el.child(div().text_size(TEXT.small).text_color(t.dim).child(L(first.plan))))
          .child(div().flex_1())
          .child(div().text_size(TEXT.caption).text_color(stale ? t.ansi3 : t.dim).tooltip(first.machine ? L("From {0}", first.machine) : L("From this computer")).child(fmtAgo(at, now))),
      )
      .children(r.windows.map((w) => this.windowRow(t, r.provider, w, now, offset)));
  }

  windowRow(t, provider, w, now, offset) {
    const f = forecast(w, now, this.samplesOf(provider, w));
    const color = kindColor(t, f.kind);
    const pct = f.kind === "waiting" ? 0 : Math.max(0, Math.min(100, f.pct ?? 0));
    const projected = f.projected ? Math.min(100, f.projected) : pct;
    let line;
    let lineColor = t.dim;
    if (f.kind === "waiting") line = L("Reset; awaiting a new reading");
    else if (f.kind === "idle") line = L("Starts with the next request");
    else if (f.kind === "unknown") line = L("No reset time reported");
    else if (f.kind === "exhausted") {
      line = L("Used up · back {0}", fmtWhen(f.resets, now, offset));
      lineColor = color;
    } else if (f.runsOut) {
      const when = [fmtWhen(f.runsOut, now, offset, true), fmtWhen(f.resets, now, offset)];
      line = f.surge && f.surge === f.runsOut ? L("Surge: may run out {0} · resets {1}", ...when) : L("May run out {0} · resets {1}", ...when);
      lineColor = color;
    } else line = L("On pace for {0} · resets {1}", fmtPct(f.projected), fmtWhen(f.resets, now, offset));
    const usedLine = w.limit ? ` · ${L("{0} of {1}", group(Math.round(w.used ?? 0)), group(Math.round(w.limit)))}` : "";
    return v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().w(58).flex_none().text_size(TEXT.small).text_color(t.muted).child(L(WINDOW_NAMES[w.id] ?? w.id)))
          .child(
            div()
              .flex_1()
              .h(8)
              .relative()
              .rounded_full()
              .bg(t.hover)
              .overflow_hidden()
              // The share the present rate adds by the reset, then what's used.
              .when(projected > pct, (el) => el.child(div().absolute().left(0).top(0).h_full().w(`${projected}%`).bg(tint(color, 0.3))))
              .child(div().absolute().left(0).top(0).h_full().w(`${pct}%`).rounded_full().bg(color))
              // An even pace: where usage would be now if spread over the window.
              .when(Number.isFinite(f.pace), (el) => el.child(div().absolute().top(0).h_full().w(1.5).left(`${Math.min(99.5, f.pace)}%`).bg(t.foreground).opacity(0.6))),
          )
          .child(div().w(44).flex_none().text_right().text_size(TEXT.small).text_color(f.kind === "waiting" ? t.dim : color).child(f.kind === "waiting" ? "—" : fmtPct(f.pct ?? 0))),
      )
      .child(div().pl(66).text_size(TEXT.caption).text_color(lineColor).truncate().child(line + usedLine));
  }

  balanceCard(t, r, now) {
    const p = providerOf(r.provider);
    const b = r.balance;
    const color = r.days !== null && r.days < 7 ? t.ansi1 : r.days !== null && r.days < 30 ? t.ansi3 : t.ansi2;
    return this.card(t)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(mark(p.icon, t.muted, 14))
          .child(div().font_medium().child(p.name))
          .when(Boolean(r.account), (el) => el.child(this.accountLabel(t, r)))
          .child(div().text_size(TEXT.small).text_color(t.dim).child(L("balance")))
          .child(div().flex_1())
          .child(div().text_size(TEXT.caption).text_color(t.dim).child(fmtAgo(b.at, now))),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().text_size(TEXT.body).font_semibold().child(L("{0} left", money(b.balance))))
          .when(!b.balance.available, (el) => el.child(div().text_size(TEXT.small).text_color(t.ansi1).child(L("not available")))),
      )
      .child(
        div()
          .text_size(TEXT.caption)
          .text_color(r.days !== null ? color : t.dim)
          .child(r.days !== null ? L("{0} spent in 7 days · lasts ~{1} at that rate", fmtCost(r.week, true), fmtSpan(r.days * DAY)) : r.week === null ? L("No forecast for {0}", b.balance.currency) : L("No priced spend in 7 days")),
      )
      .when(Array.isArray(b.daily?.days) && b.daily.days.length > 0, (el) => el.child(this.costChart(t, r.key, b.daily.days)));
  }

  // The provider's own cost by day, stacked by model, as its usage page shows it.
  costChart(t, rowKey, days) {
    const totals = {};
    for (const d of days) for (const [m, v] of Object.entries(d.models ?? {})) totals[m] = (totals[m] ?? 0) + v;
    const models = Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([m]) => m);
    const palette = [t.ansi3, t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi1];
    const colorOf = (m) => palette[models.indexOf(m) % palette.length];
    const sum = (d) => Object.values(d.models ?? {}).reduce((a, x) => a + x, 0);
    const max = Math.max(1e-9, ...days.map(sum));
    const total = Object.values(totals).reduce((a, x) => a + x, 0);
    const hover = days.find((d) => `${rowKey}|${d.date}` === this.hoverCostDay);
    const hoverText = hover
      ? `${fmtDay(hover.date)}: ${fmtCost(sum(hover))}${Object.entries(hover.models ?? {}).sort((a, b) => b[1] - a[1]).map(([m, v]) => ` · ${m} ${fmtCost(v)}`).join("")}`
      : null;
    const labels = new Set([0, Math.round((days.length - 1) / 3), Math.round(((days.length - 1) * 2) / 3), days.length - 1]);
    return v_flex()
      .mt(4)
      .gap(4)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(div().text_size(TEXT.small).text_color(t.muted).child(L("Cost {0}", fmtCost(total))))
          .child(div().text_size(TEXT.caption).text_color(t.dim).child(L("{0} days", days.length)))
          .child(div().flex_1())
          .children(
            models.map((m) =>
              h_flex()
                .gap(5)
                .items_center()
                .text_size(TEXT.caption)
                .child(div().size(7).rounded_full().bg(colorOf(m)))
                .child(div().text_color(t.muted).child(m))
                .child(div().text_color(t.dim).child(fmtCost(totals[m]))),
            ),
          ),
      )
      .child(
        h_flex()
          .h(72)
          .gap(2)
          .items_end()
          .children(
            days.map((d) =>
              v_flex()
                .id(`usage-cost-${rowKey}-${d.date}`)
                .flex_1()
                .h_full()
                .justify_end()
                .rounded(RADIUS.small)
                .when(this.hoverCostDay === `${rowKey}|${d.date}`, (el) => el.bg(t.hover))
                .on_hover((on, cx) => {
                  const key = `${rowKey}|${d.date}`;
                  this.hoverCostDay = on ? key : this.hoverCostDay === key ? null : this.hoverCostDay;
                  cx.notify();
                })
                .children(
                  models
                    .filter((m) => d.models?.[m])
                    .reverse()
                    .map((m) => div().w_full().h(Math.max(1, (d.models[m] / max) * 68)).bg(colorOf(m))),
                ),
            ),
          ),
      )
      .child(
        h_flex()
          .h(14)
          .gap(2)
          .children(days.map((d, i) => div().flex_1().min_w(0).text_size(TEXT.badge).text_color(t.dim).whitespace_nowrap().child(labels.has(i) ? fmtDay(d.date) : ""))),
      )
      .child(div().h(16).text_size(TEXT.caption).text_color(t.muted).truncate().child(hoverText ?? " "));
  }

  // ---------------------------------------------------------------- totals and bars

  totalsSection(t, data) {
    const tot = data.total;
    const change = (a, b) => {
      if (!data.prev || !b) return null;
      const d = ((a - b) / b) * 100;
      return L("{0}% vs previous", `${d >= 0 ? "+" : ""}${Math.round(d)}`);
    };
    const tile = (label, value, note = null, tip = null) =>
      v_flex()
        .flex_1()
        .min_w(0)
        .p(12)
        .gap(3)
        .rounded(RADIUS.row)
        .border(hairline())
        .border_color(t.border)
        .when(Boolean(tip), (el) => el.id(`usage-tile-${label}`).tooltip(tip))
        .child(div().text_size(TEXT.caption).text_color(t.dim).child(label))
        .child(div().text_size(TEXT.body).font_semibold().truncate().child(value))
        .child(div().text_size(TEXT.caption).text_color(t.dim).truncate().child(note ?? " "));
    const unpricedShare = tot.tokens ? tot.unpriced / tot.tokens : 0;
    return h_flex()
      .gap(12)
      .child(tile(L("Tokens"), fmtTokens(tot.tokens), change(tot.tokens, data.prev?.tokens), L("Input {0} · output {1} · cache read {2} · cache write {3}", fmtTokens(tot.input), fmtTokens(tot.output), fmtTokens(tot.cacheRead), fmtTokens(tot.cacheWrite))))
      .child(
        tile(
          L("Cost"),
          fmtCost(tot.cost, true),
          unpricedShare > 0.01 ? L("{0}% of tokens have no price", Math.round(unpricedShare * 100)) : change(tot.cost, data.prev?.cost),
          L("API prices: what the same tokens would cost without a subscription. Pi reports its own; Claude Code and Codex use Pi's price table and the prices setting."),
        ),
      )
      .child(tile(L("Replies"), group(tot.n), change(tot.n, data.prev?.n)))
      .child(tile(L("Cached"), tot.tokens ? fmtPct(((tot.cacheRead) / tot.tokens) * 100) : "—", L("of tokens read from cache")));
  }

  barsSection(t, data, offset) {
    const max = Math.max(1, ...data.bars.map((b) => Object.values(b.agents).reduce((a, x) => a + x, 0)));
    const agentsShown = data.byAgent.map(([a]) => a);
    const every = Math.ceil(data.bars.length / 15);
    const hover = data.bars.find((b) => b.key === this.hoverBar);
    const title = { hours: L("Tokens by hour"), days: L("Tokens by day"), months: L("Tokens by month") }[data.span.kind];
    const hoverText = hover
      ? `${data.span.kind === "hours" ? fmtWhen(Number(hover.key) * 3600e3, Date.now(), offset) : data.span.kind === "days" ? fmtDay(hover.key) : hover.key}: ${fmtTokens(Object.values(hover.agents).reduce((a, x) => a + x, 0))}${Object.entries(hover.agents).sort((a, b) => b[1] - a[1]).map(([a, v]) => ` · ${agentOf(a).name} ${fmtTokens(v)}`).join("")}`
      : null;
    return v_flex()
      .child(
        this.groupTitle(
          t,
          title,
          null,
          h_flex()
            .gap(10)
            .children(
              data.byAgent.map(([a, v]) =>
                h_flex()
                  .gap(5)
                  .items_center()
                  .text_size(TEXT.caption)
                  .child(div().size(7).rounded_full().bg(agentOf(a).color(t)))
                  .child(div().text_color(t.muted).child(agentOf(a).name))
                  .child(div().text_color(t.dim).child(fmtTokens(v.tokens))),
              ),
            ),
        ),
      )
      .child(
        h_flex()
          .h(110)
          .gap(data.bars.length > 40 ? 1 : 3)
          .items_end()
          .children(
            data.bars.map((b) => {
              return v_flex()
                .id(`usage-bar-${b.key}`)
                .flex_1()
                .h_full()
                .justify_end()
                .rounded(RADIUS.small)
                .when(this.hoverBar === b.key, (el) => el.bg(t.hover))
                .on_hover((on, cx) => {
                  this.hoverBar = on ? b.key : this.hoverBar === b.key ? null : this.hoverBar;
                  cx.notify();
                })
                .children(
                  agentsShown
                    .filter((a) => b.agents[a])
                    .reverse()
                    .map((a) =>
                      div()
                        .w_full()
                        .h(Math.max(1, (b.agents[a] / max) * 104))
                        .bg(agentOf(a).color(t)),
                    ),
                );
            }),
          ),
      )
      .child(
        h_flex()
          .h(16)
          .mt(4)
          .gap(data.bars.length > 40 ? 1 : 3)
          .children(data.bars.map((b, i) => div().flex_1().min_w(0).text_size(TEXT.badge).text_color(t.dim).overflow_hidden().child(i % every === 0 ? b.label : ""))),
      )
      .child(div().h(16).text_size(TEXT.caption).text_color(t.muted).truncate().child(hoverText ?? " "));
  }

  // ---------------------------------------------------------------- lists

  listRow(t, id, { color, label, sub = null, share, tokens, cost, unpriced = false, onClick = null, active = false, iconPath = null }) {
    return h_flex()
      .id(id)
      .h(26)
      .flex_none()
      .px(6)
      .gap(8)
      .items_center()
      .rounded(RADIUS.row)
      .when(active, (el) => el.bg(activeFill(t)))
      .when(Boolean(onClick), (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(active ? activeFill(t) : t.hover))
          .on_click((_e, cx) => {
            onClick();
            cx.notify();
          }),
      )
      .child(iconPath ? mark(iconPath, color, 12) : div().size(8).flex_none().rounded_full().bg(color))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .child(div().truncate().text_size(TEXT.small).child(label))
          .when(Boolean(sub), (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(sub))),
      )
      .child(div().w(54).flex_none().h(4).rounded_full().bg(t.hover).overflow_hidden().child(div().h_full().w(`${Math.max(1, Math.min(100, share * 100))}%`).bg(color)))
      .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.muted).child(fmtTokens(tokens)))
      .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.dim).child(cost === null ? L("no price") : fmtCost(cost, true) + (unpriced ? "+" : "")));
  }

  projectsSection(t, data, names) {
    const all = data.byProject;
    const top = all.slice(0, 10);
    const colors = [t.ansi4, t.ansi5, t.ansi6, t.ansi2, t.ansi3, t.ansi12, t.ansi13, t.ansi14, t.ansi10, t.ansi11];
    return v_flex()
      .child(this.groupTitle(t, L("Projects"), all.length))
      .children(
        top.map((p, i) =>
          this.listRow(t, `usage-project-${i}`, {
            color: colors[i % colors.length],
            label: names.name(p.name),
            share: data.total.tokens ? p.tokens / data.total.tokens : 0,
            tokens: p.tokens,
            cost: p.priced ? p.cost : null,
            unpriced: p.priced > 0 && p.priced < p.n,
            active: this.project === p.folder,
            onClick: () => {
              this.project = this.project === p.folder ? null : p.folder;
            },
          }),
        ),
      )
      .when(all.length > top.length, (el) => el.child(div().px(6).h(22).text_size(TEXT.caption).text_color(t.dim).child(L("{0} more, {1} together.", all.length - top.length, fmtTokens(all.slice(10).reduce((a, p) => a + p.tokens, 0))))))
      .when(!all.length, (el) => el.child(div().px(6).text_size(TEXT.small).text_color(t.dim).child(L("Nothing in this range."))));
  }

  modelsSection(t, data) {
    const all = data.byModel;
    const top = all.slice(0, 10);
    return v_flex()
      .child(this.groupTitle(t, L("Models"), all.length))
      .children(
        top.map((m, i) =>
          this.listRow(t, `usage-model-${i}`, {
            color: agentOf(m.agent).color(t),
            iconPath: agentOf(m.agent).icon,
            label: m.model,
            sub: m.agent === "claude" && m.provider === "anthropic" ? null : m.agent === "codex" && m.provider === "openai" ? null : `${agentOf(m.agent).name} · ${providerOf(m.provider).name}`,
            share: data.total.tokens ? m.tokens / data.total.tokens : 0,
            tokens: m.tokens,
            cost: m.priced ? m.cost : null,
            unpriced: m.priced > 0 && m.priced < m.n,
          }),
        ),
      )
      .when(all.length > top.length, (el) => el.child(div().px(6).h(22).text_size(TEXT.caption).text_color(t.dim).child(L("{0} more.", all.length - top.length))))
      .when(!all.length, (el) => el.child(div().px(6).text_size(TEXT.small).text_color(t.dim).child(L("Nothing in this range."))));
  }

  sessionsSection(t, data, names, now) {
    const list = data.sessions;
    return v_flex()
      .child(this.groupTitle(t, L("Biggest sessions"), list.length))
      .children(
        list.map((s, i) =>
          h_flex()
            .id(`usage-session-${i}`)
            .h(26)
            .flex_none()
            .px(6)
            .gap(8)
            .items_center()
            .rounded(RADIUS.row)
            .child(mark(agentOf(s.agent).icon, agentOf(s.agent).color(t), 12))
            .child(div().w(150).flex_none().truncate().text_size(TEXT.small).child(names.name(data.names.get(s.project ?? "") ?? s.project ?? L("(no folder)"))))
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(`${s.model ?? ""}${s.machine ? ` · ${s.machine}` : ""}`))
            .child(div().w(84).flex_none().text_right().text_size(TEXT.caption).text_color(t.dim).child(fmtAgo(s.last, now)))
            .child(div().w(64).flex_none().text_right().text_size(TEXT.caption).text_color(t.dim).child(fmtSpan(s.last - s.first)))
            .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.muted).child(fmtTokens(s.tokens)))
            .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.dim).child(s.cost === null ? L("no price") : fmtCost(s.cost, true))),
        ),
      )
      .when(!list.length, (el) => el.child(div().px(6).text_size(TEXT.small).text_color(t.dim).child(L("No sessions in this range."))));
  }

  machinesSection(t, data, now) {
    const entries = Object.entries(this.history.machines);
    const usage = Object.fromEntries(data.byMachine);
    return v_flex()
      .child(this.groupTitle(t, L("Machines"), entries.length))
      .children(
        entries.map(([name, m], i) => {
          const failed = m.error && (m.failedAt ?? 0) >= (m.at ?? 0);
          const nodeMajor = Number(String(m.node ?? "").split(".")[0]);
          const note = failed ? problemText(m.error) : `${m.host ?? ""} · Node ${m.node ?? "?"}${nodeMajor && nodeMajor < 26 ? ` ${L("({0} expected)", 26)}` : ""} · ${L("read in {0} ms", m.ms ?? 0)}`;
          return h_flex()
            .id(`usage-machine-${i}`)
            .h(26)
            .flex_none()
            .px(6)
            .gap(8)
            .items_center()
            .child(div().size(8).flex_none().rounded_full().bg(failed ? t.ansi1 : t.ansi2))
            .child(div().w(150).flex_none().truncate().text_size(TEXT.small).child(name || L("This computer")))
            .child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(failed ? t.ansi1 : t.dim).child(note))
            .child(div().w(84).flex_none().text_right().text_size(TEXT.caption).text_color(t.dim).child(fmtAgo(m.at, now)))
            .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.muted).child(fmtTokens(usage[name]?.tokens ?? 0)))
            .child(div().w(64).flex_none().text_right().text_size(TEXT.small).text_color(t.dim).child(fmtCost(usage[name]?.cost ?? 0, true)));
        }),
      )
      .when(!entries.length, (el) => el.child(div().px(6).text_size(TEXT.small).text_color(t.dim).child(this.busy ? L("Reading usage…") : L("Not read yet."))));
  }

  yearSection(t, _names) {
    const y = year(this.history, { project: this.project });
    const weeks = [];
    for (let i = 0; i < y.days.length; i += 7) weeks.push(y.days.slice(i, i + 7));
    const level = (n) => (!n || !y.max ? 0 : n >= y.max * 0.5 ? 4 : n >= y.max * 0.2 ? 3 : n >= y.max * 0.05 ? 2 : 1);
    const fill = [t.hover, tint(t.ansi2, 0.3), tint(t.ansi2, 0.5), tint(t.ansi2, 0.75), t.ansi2];
    const summary = y.busiest
      ? [L("Busiest {0}", fmtDay(y.busiest.day)), fmtTokens(y.busiest.tokens), L("{0} active days", y.active), L("longest streak {0} days", y.longest)].join(" · ")
      : L("No usage in the last year.");
    return v_flex()
      .child(this.groupTitle(t, L("The year")))
      .child(
        h_flex()
          .gap(2)
          .children(
            weeks.map((w) =>
              v_flex()
                .gap(2)
                .children(
                  w.map((d) =>
                    div()
                      .id(`usage-day-${d.day}`)
                      .size(10)
                      .rounded(RADIUS.small)
                      .bg(fill[level(d.tokens)])
                      .tooltip(`${fmtDay(d.day)}: ${fmtTokens(d.tokens)}`),
                  ),
                ),
            ),
          ),
      )
      .child(div().mt(6).text_size(TEXT.caption).text_color(t.dim).child(summary));
  }

  problemsSection(t) {
    return v_flex()
      .child(this.groupTitle(t, L("Problems"), this.problems.length))
      .children(this.problems.map(problemText).map((p) => div().px(6).text_size(TEXT.small).text_color(t.ansi1).whitespace_normal().child(/[.…]$/.test(p) ? p : `${p}.`)));
  }
}
