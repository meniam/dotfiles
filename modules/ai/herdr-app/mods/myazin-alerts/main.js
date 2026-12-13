// Myazin Alerts: every alert about agents in one place. It runs in two roles.
//
// Watcher: an empty floating block in the layout. Twice a second it compares each agent's status
// with the last look and, when one needs you or finished while you weren't looking, plays a
// sound, posts an alert inside the window and a system notification, and keeps the Dock badge.
// Each of them has its own setting in mod.json.
//
// Toast: the layout's "toast" mod, so it draws every notification in the window. It hides the
// agent alerts Herdr posts itself, since the watcher posts its own, and draws the rest as the
// shipped toast does.
import { displayNames } from "./privacy.js";
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, appHome, checking, closeOverlay, exec, focused, hc, notify, playSound, props, run, setBadge, terminals, theme, window } from "herdr";
import { loadSettings, duration } from "./settings.js";
import { alert, escapeMarkup } from "./words.js";

// Preferences a person may change in the installed mod.json under `settings`.
const DEFAULT_SETTINGS = {
  inside: { blocked: true, done: true, message: true, duration: "6s", emoji: { blocked: "✋", done: "✅" } },
  outside: { blocked: true, done: true, whenActive: false },
  // "herdr": Herdr's own sound; a name such as "Glass": a sound from ~/Library/Sounds,
  // /Library/Sounds or /System/Library/Sounds, as in Canoe; a path: that file; "": silence.
  sound: { blocked: "herdr", done: "herdr" },
  badge: true,
};

const BUSY = new Set(["working", "blocked"]);
const CHECK_MS = 500;
// How much history above an agent's screen is read for its question or reply: none. The visible
// screen holds the question or the end of the reply, and history makes hc scroll a full-screen
// agent such as Claude Code and wait for it, about 3.5 s, while the screen alone takes ~10 ms.
const SCREEN_LINES = 0;
// Marks the alerts this mod posts, so its toast role tells them from Herdr's own.
const ICON = "mods/myazin-alerts/icons/alert.svg";
// The title's line height, which the dot is centered on.
const TITLE_LINE = 18;
// Ours are posted to stay up for a day; the toast closes itself instead, and waits while the
// pointer is over it. After the pointer leaves, it closes this much later.
const HERDR_TIMEOUT_MS = 24 * 3600 * 1000;
const AFTER_LEAVE_MS = 2000;
// Ours are filled with the teal of Claude Code's highlighted line, a little lighter under the
// pointer. Herdr's toast frame rounds its corners by FRAME_RADIUS; square fills poke out past it.
const FILL = { base: "#18252b", hover: "#1f3038" };
const FRAME_RADIUS = 6;

const LEVEL = { blocked: "warning", done: "success" };
// The dot's color by level, from the theme.
const DOT = { error: "blocked", warning: "blocked", success: "done", info: "accent" };

// macOS. $1 a sound's name or path. A name is looked up as Canoe does, in the person's, the
// computer's and the system's Sounds folders; afplay plays aiff, wav, mp3, m4a and caf.
const SOUND_SCRIPT = `
case "$1" in
  /*) file="$1" ;;
  "~/"*) file="$HOME/\${1#??}" ;;
  *) file=
     for dir in "$HOME/Library/Sounds" /Library/Sounds /System/Library/Sounds; do
       for ext in aiff aif wav mp3 m4a caf; do
         [ -f "$dir/$1.$ext" ] && { file="$dir/$1.$ext"; break 2; }
       done
     done ;;
esac
[ -n "$file" ] && [ -f "$file" ] || exit 3
exec afplay "$file"
`;

// Linux. Detached, with its output closed, so exec answers at once and a click still works
// after exec's 30-second limit.
const DETACH = `setsid -f sh -c "$1" sh "$2" "$3" "$4" >/dev/null 2>&1 </dev/null`;

// $1 the title, $2 the body, $3 the agent.focus arguments. Hyprland 0.56's Lua config takes
// only the first focus form, older Hyprland only the second.
const LINUX_SCRIPT = `
action=$(notify-send -a Herdr -i herdr-app -A default=Open -- "$1" "$2")
[ "$action" = default ] || exit 0
herdr-app do agent.focus "$3"
command -v hyprctl >/dev/null || exit 0
hyprctl dispatch 'hl.dsp.focus({ window = "class:^(herdr-app)$" })' >/dev/null 2>&1 ||
  hyprctl dispatch focuswindow 'class:^(herdr-app)$' >/dev/null 2>&1
`;

// macOS. $1 MyazinAlerts.app, $2 the title, $3 where, $4 the message, $5 the agent.focus
// arguments. open returns once the app is launched, and macOS lets only an app it launched ask
// to post. Without the app, osascript posts the same words, with no icon and no click.
const MAC_SCRIPT = `
herdr=$(command -v herdr-app || true)
[ -d "$1" ] && exec open -g -n "$1" --args post "$2" "$3" "$4" "$5" "$herdr"
exec osascript -e 'on run argv' -e 'display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)' -e 'end run' "$2" "$3" "$4"
`;

// An alert Herdr posts itself about an agent: the click goes to it, and it isn't one of ours.
export function herdrAgentAlert(p) {
  return p?.action?.name === "agent.focus" && !isOurs(p);
}

// Ours carry ICON in `icon`, then "#" and the alert's emoji, then "#" and how long it shows, in
// milliseconds: notify() passes nothing else to the toast.
function isOurs(p) {
  return typeof p?.icon === "string" && p.icon.split("#")[0] === ICON;
}

function marks(p) {
  const [, emoji = "", ms = ""] = p.icon.split("#");
  return { emoji, ms: Number(ms) || 6000 };
}

// You're looking at an agent when Herdr is the active window and its tab is the shown one.
function looking(agent) {
  if (!window()?.active) return false;
  return focused()?.tab === agent.tab;
}

// What happened to an agent between two looks, or null when nothing worth an alert did.
export function eventOf(agent, before) {
  if (agent.status === before) return null;
  if (agent.status === "blocked") return "blocked";
  if (agent.status === "done" && BUSY.has(before) && !looking(agent)) return "done";
  return null;
}

// Do not send screen excerpts to the system notification service while sharing.
function privateAlert(agent, event, names) {
  return alert({
    ...agent,
    space_name: names.name(agent.space_name),
    tab_name: names.tab(agent.tab_name, agent.program?.name),
    title: "Agent",
  }, event, "");
}

class Watcher {
  constructor(cx) {
    this.settings = DEFAULT_SETTINGS;
    this.warned = false;
    this.platform = window()?.platform;
    const current = agents();
    this.seen = new Map(current.map((a) => [a.address, a.status]));
    this.helper = `${appHome()}/mods/myazin-alerts/bin/MyazinAlerts.app`;
    this.updateBadge(current);
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("myazin-alerts", DEFAULT_SETTINGS);
      this.settings = settings;
      for (const problem of problems) console.warn(`myazin-alerts mod.json settings: ${problem}`);
      this.badge = undefined;
      this.updateBadge(agents());
      cx.notify();
    });
    cx.timer.every(CHECK_MS, () => this.check());
  }

  subAgents() {
    const children = new Set();
    for (const t of terminals()) if (t?.parent) children.add(t.address);
    return children;
  }

  // Alerts for each agent whose status changed since the last look, including a new agent's
  // first one. Agents already there when it starts count as seen, and a sub-agent says nothing,
  // since its parent speaks for it.
  check() {
    const current = agents();
    // Only a blocked badge or a pending alert needs the terminal snapshot.
    let subAgents = this.updateBadge(current);
    const live = new Set();
    for (const a of current) {
      live.add(a.address);
      const before = this.seen.get(a.address);
      if (before === a.status) continue;
      this.seen.set(a.address, a.status);
      const event = eventOf(a, before);
      if (!event) continue;
      subAgents ??= this.subAgents();
      if (!subAgents.has(a.address)) this.announce(a, event);
    }
    for (const address of this.seen.keys()) if (!live.has(address)) this.seen.delete(address);
  }

  updateBadge(current) {
    if (this.platform !== "macos") return;
    let subAgents;
    let blocked = 0;
    if (this.settings.badge) {
      for (const a of current) {
        if (a.status !== "blocked") continue;
        subAgents ??= this.subAgents();
        if (!subAgents.has(a.address)) blocked++;
      }
    }
    const badge = blocked ? String(blocked) : null;
    if (badge !== this.badge) {
      this.badge = badge;
      setBadge(badge);
    }
    return subAgents;
  }

  async announce(agent, event) {
    const s = this.settings;
    this.sound(s.sound[event], event);
    const inside = s.inside[event];
    const outside = s.outside[event] && (s.outside.whenActive || !window()?.active)
      && (this.platform === "macos" || this.platform === "linux");
    if (!inside && !outside) return;
    const screen = !displayNames().hidden && (outside || s.inside.message) ? await this.screen(agent.address) : "";
    const names = displayNames();
    const said = names.hidden ? privateAlert(agent, event, names) : alert(agent, event, screen);
    if (inside) this.inside(agent, event, said);
    if (outside) await this.outside(agent, said);
  }

  sound(choice, event) {
    if (!choice) return;
    if (choice === "herdr") { playSound(event); return; }
    if (this.platform !== "macos") { playSound(choice); return; }
    exec("sh", ["-c", SOUND_SCRIPT, "sh", choice]).then((r) => {
      if (r?.code === 3) console.warn(`myazin-alerts: no sound named ${choice}`);
    }, () => {});
  }

  // The body's first line says where, the rest what it asked or said; the toast role splits it.
  inside(agent, event, said) {
    const message = this.settings.inside.message ? said.message : "";
    notify({
      title: said.title,
      body: [said.where, message].filter(Boolean).join("\n"),
      level: LEVEL[event],
      icon: `${ICON}#${this.settings.inside.emoji[event] ?? ""}#${duration(this.settings.inside.duration, 6000)}`,
      timeout: HERDR_TIMEOUT_MS,
      action: { name: "agent.focus", args: { terminal: agent.address } },
    });
  }

  async outside(agent, said) {
    const target = JSON.stringify({ terminal: agent.address });
    const args = this.platform === "macos"
      ? ["-c", MAC_SCRIPT, "sh", this.helper, said.title, said.where, said.message, target]
      : ["-c", DETACH, "sh", LINUX_SCRIPT, said.title, escapeMarkup([said.where, said.message].filter(Boolean).join(" · ")), target];
    try {
      await exec("sh", args);
    } catch (error) {
      if (this.warned) return;
      this.warned = true;
      console.warn(`myazin-alerts: couldn't post a notification: ${error}`);
    }
  }

  // The agent's screen and recent history, or nothing when it can't be read.
  async screen(address) {
    try {
      const read = await hc(["read", address, "--lines", String(SCREEN_LINES)]);
      return read?.code === 0 ? read.stdout : "";
    } catch {
      return "";
    }
  }
}

class MyazinAlerts extends View {
  init(_props, cx) {
    if (checking()) return;
    // Herdr opens the toast role as an overlay; the watcher is a block in the layout.
    if (props()?.overlay) {
      this.toast = true;
      if (herdrAgentAlert(props())) closeOverlay(props().overlay);
      else if (isOurs(props())) this.closeLater(cx, marks(props()).ms);
      return;
    }
    this.watcher = new Watcher(cx);
  }

  // Closes the toast `ms` from now, unless the pointer is over it then; leaving starts a short
  // countdown again.
  closeLater(cx, ms) {
    const overlay = props().overlay;
    this.hovered = false;
    this.closeAt = Date.now() + ms;
    cx.timer.every(200, () => {
      if (!this.hovered && Date.now() >= this.closeAt) closeOverlay(overlay);
    });
  }

  hover(hovered, cx) {
    this.hovered = hovered;
    cx?.notify();
    if (!hovered) this.closeAt = Math.max(this.closeAt ?? 0, Date.now() + AFTER_LEAVE_MS);
  }

  render() {
    if (!this.toast) return div();
    const p = props() ?? {};
    if (herdrAgentAlert(p)) return div();
    const t = theme();
    const ours = isOurs(p);
    const names = displayNames();
    // An open toast may predate the toggle. Rebuild it without its original text.
    let titleText = p.title;
    let bodyText = p.body;
    if (names.hidden) {
      const agent = ours && agents().find((a) => a.address === p.action?.args?.terminal);
      const safe = agent && privateAlert(agent, p.level === "warning" ? "blocked" : "done", names);
      titleText = safe?.title ?? ({ error: "Error", warning: "Warning", success: "Success" }[p.level] ?? "Notification");
      bodyText = safe?.where ?? "";
    }
    const [first, ...rest] = String(bodyText ?? "").split("\n");
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const shownCommand = login ? `hc machine login ${names.name(login[1])}` : null;
    const text = (value) => (p.fitHeight ? div().child(value) : div().truncate().child(value));
    const muted = (value) => text(value).text_size(12).text_color(t.muted);
    const title = text(login ? `${names.name(login[1])} needs a login: run` : titleText ?? "").font_semibold().text_size(13).line_height(`${TITLE_LINE}px`).text_color(t.foreground);
    // Ours: the title, where (space · tab), a gap, then what the agent asked or said.
    // Ours runs to three lines: its emoji sits on the title's line, and the two are centered
    // in the toast together.
    const emoji = ours ? marks(p).emoji : "";
    const content = ours
      ? h_flex().flex_1().min_w(0).items_start().gap(8)
        .when(Boolean(emoji), (el) => el.child(h_flex().h(TITLE_LINE).flex_none().items_center().text_size(13).child(emoji)))
        .child(v_flex().flex_1().overflow_hidden()
          .child(title)
          .when(Boolean(first), (el) => el.child(muted(first)))
          .when(rest.length > 0, (el) => el.child(text(rest.join(" ")).mt(6).text_size(12).text_color(t.foreground))))
      : null;
    const body = p.fitHeight ? bodyText : first;
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      // Ours fill the toast's height, so their sides are as tight as its top and bottom.
      .px(ours ? 6 : 18)
      .gap(12)
      .items_center()
      .bg(ours ? (this.hovered ? FILL.hover : FILL.base) : t.popover)
      .rounded(FRAME_RADIUS)
      .cursor_pointer()
      .when(!ours, (el) => el.hover((s) => s.bg(t.hover)))
      .when(ours, (el) => el.on_hover((hovered, hcx) => this.hover(hovered, hcx)))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .when(!ours, (el) => el.child(div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"])))
      .child(content ??
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(title)
          .when(!login && Boolean(body), (el) => el.child(muted(body)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(shownCommand).text_size(12).text_color(t.muted).child(shownCommand))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, ecx) => { ecx.stop_propagation(); ecx.write_to_clipboard(command); this.copied = true; ecx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}

export default MyazinAlerts;
