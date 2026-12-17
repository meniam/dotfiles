// The spaces list: right-aligned branches, ahead/behind counts and nested worktrees.
// Repository facts follow each space's first terminal.
import { displayNames } from "../privacy.js";
import { appear, arm, armed } from "../motion.js";
import { fieldBorder, fieldLine } from "../field.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, InputState, Input } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  run,
  openOverlay,
  hc,
  theme,
  shared,
  setShared,
  window,
  checking,
  agents,
  nextCommand,
  home,
  notify,
} from "herdr";
import { checkoutSnapshot, partsOf } from "../git/checkouts.js";
import { ContainerControls } from "./containers.js";
import { gitMethods } from "./spaces-git.js";
import { orderMethods, SPACE_SORTS, spaceSortOf } from "./spaces-order.js";
import { loadSettings } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";
import { narrow, resizeSidebar } from "./find-node.js";
import { TEXT, Icon, IconButton, Badge, Rail, Menu, MenuOption, activeFill } from "./ui.js";
import {
  FOLDERS,
  MACHINE_COLORS_KEY,
  ASK,
  colorFill,
  machineColor,
  machinePaint,
  foldersOf,
  folderFor,
  putInFolder,
  projectKey,
  assignFolder,
  changeFolders,
  foldAll,
  reorderFolder,
  newFolderId,
  keyOf,
  expandHome,
} from "./folders.js";

const USUAL_BRANCHES = new Set(["main", "master"]);
const rowHeight = ({ tree }) => (tree ? 28 : 30);

// A shown-space change this soon after a press in the list came from that press, so the
// row under the pointer stays where it is.
const CLICK_MS = 1000;

// Agents by space: how many work, need you, finished unseen. One pass over agents().
function countAgents(list) {
  const by = new Map();
  for (const a of list) {
    let n = by.get(a.space);
    if (!n) by.set(a.space, (n = { total: 0, working: 0, blocked: 0, done: 0 }));
    n.total++;
    if (a.status === "working") n.working++;
    else if (a.status === "blocked") n.blocked++;
    else if (a.status === "done") n.done++;
  }
  return by;
}

// The filter row's height (a 28px field and 6px below) and how it slides.
const FILTER_HEIGHT = 34;
const FILTER_MOTION = { duration: 120, easing: "ease-out" };

export class Spaces {
  // ── Lifecycle and refresh scheduling ──────────────────────────────────────

  init(_props, cx) {
    this.settings = DEFAULT_SETTINGS;
    // Repository caches are keyed by [machine, folder], so equal paths on
    // different machines cannot share Git state. null means not a repo.
    this.git = Object.create(null);
    this.checked = {}; // Checkout key -> last Git read time.
    this.unsure = new Set(); // Transient failures, eligible for retry.
    this.pending = new Set();
    this.inFlight = new Map(); // The value records a real change during this read.
    this.used = new Set();
    this.countKeys = new Set();
    this.branches = new Map();
    this.before = new Map(); // First answer replaced since the last completed drain.
    this.machineListChanged = false;
    this.gitVersion = 0; // bumped whenever this.git changes, so the tick can skip unchanged work
    this.layoutSig = null; // what the last parents/nesting pass saw

    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = new Map(); // Space ID -> checkout key at the previous refresh.
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.folderDrag = null;
    this.over = null;
    this.overFolder = null; // { m, id } a folder header under a dragged space, or "out"
    this.hot = null; // the folder header under the pointer, for its + button
    this.adopting = null; // a new space asked for from a folder, waiting to go in it
    this.machineBusy = new Map(); // machine -> what its menu asked that's under way
    this.renderFrame = null;
    // Brings the shown space and its rows into view when the shown space changes, as from a key.
    this.listScroll = ScrollHandle.new();
    this.lastShown = undefined;
    this.revealing = false;
    this.clickedAt = -Infinity;
    this.sortOpen = false;
    this.sortFocus = cx.focus_handle();
    // The filter over the list (settings.filter). Made here: Herdr makes text boxes outside render.
    this.filter = InputState.new({ placeholder: "Filter spaces" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.filter.on("submit", (_e, cx) => this.showFirstMatch(cx));
    // The header's filter button shows the field. It hides again once it has neither the
    // keyboard nor words, as Myazin Files' filter does, so it starts hidden.
    this.filterShown = false;
    this.filter.on("focus", (_e, cx) => {
      this.filterFocused = true;
      cx.notify();
    });
    this.filter.on("blur", (_e, cx) => {
      this.filterFocused = false;
      if (!this.filter.value().trim()) {
        this.setFilterShown(false);
        this.filterClosedAt = Date.now();
      }
      cx.notify();
    });
    // Each tab's last state and when it changed (ms), kept across restarts, for Recent.
    try {
      this.changed = JSON.parse(localStorage.getItem("spaces.changed") ?? "{}");
    } catch {
      this.changed = {};
    }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    this.frozen = null;
    this.ordering = null; // the last batch of space moves, and when it was made
    this.machines = [];
    this.folded = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem("machines.folded") ?? "[]");
      this.folded = new Set(Array.isArray(saved) ? saved : []);
    } catch {
      /* Ignore invalid saved UI state. */
    }
    // Machines being reconnected, kept across restarts.
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting))
        this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch {
      this.reconnecting = {};
    }
    // A check loads the mod once and nothing more: no helpers, no timers, no Git.
    if (checking()) return;
    this.applySettings(cx);
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => {
      if (!window()?.active) return;
      if (this.machines.length || machines().some((m) => m.name) || Date.now() - (this.lastMachineRead ?? 0) >= 60000)
        this.refreshMachines(cx);
    });
    // Sample terminal state and drain debounced watch events on the same tick.
    cx.timer.every(250, (cx) => this.checkNew(cx));
    // keys.json: myazin-sidebar.next / .prev walk the list as it is shown (sorted, nested,
    // filtered); myazin-sidebar.filter puts the keyboard in the filter.
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const command = await nextCommand();
          if (command.startsWith("stack:")) this.containers?.choose(command.slice(6), cx);
          else if (command === "fold-all" || command === "unfold-all") foldAll(command === "fold-all");
          else if (command === "next") this.step(1);
          else if (command === "prev") this.step(-1);
          else if (command === "filter" && this.settings.filter !== "off") {
            this.setFilterShown(true);
            cx.timer.after(16, () => this.filter.focus());
          }
          // The rest is for the lists view's agents (views/lists.js).
          else this.onCommand?.(command);
          cx.notify();
        }
      } catch {
        // No key commands here (a closed copy, or a test): the list works without them.
      }
    });
  }

  // Read the installed mod.json once; Herdr restarts the mod when it changes.
  applySettings(cx) {
    cx.spawn(async (cx) => {
      const { settings, problems } = await loadSettings("myazin-sidebar", DEFAULT_SETTINGS);
      this.settings = settings;
      if (settings.containers && ["macos", "linux"].includes(window()?.platform)) {
        this.containers = new ContainerControls();
        this.containers.update(this, cx, true);
      }
      for (const problem of problems) console.warn(`myazin-sidebar mod.json settings: ${problem}`);
      cx.notify();
    });
  }

  // ── Space navigation and worktree/machine grouping ────────────────────────

  menu(w, g) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({
      mod: "myazin-menu",
      kind: "popup",
      width: 246,
      height: 420,
      // myazin-menu draws its own frame (props.frame), so the whole menu fades in.
      frame: "none",
      props: {
        tab: "space", frame: true,
        target: {
          id: w.id, tree: this.isTree(w.id), folder: this.folderAt?.get(w.id) ?? null,
          project: this.projectOf(w.id),
          stacks: this.containers?.menu(w.id) ?? [],
          checkout: g?.root ? { root: g.root, linked: g.linked } : null,
        },
      },
    });
  }

  // The machines the list shows: this computer, then the others by name once there are any.
  remoteMachines(rows) {
    return [
      ...new Set([
        ...rows.map((r) => r.w.machine).filter(Boolean),
        ...this.machines.map((m) => m.name),
        ...Object.keys(this.reconnecting),
      ]),
    ].sort();
  }

  projectOf(id) {
    const key = this.at.get(id);
    if (!key) return this.folderMatches?.entries.get(id)?.project;
    return this.unsure.has(key) ? null : projectKey(this.git[key], partsOf(key)[1]);
  }

  // Seed pre-existing assignments and moves made before Git answered. Record
  // each move once so a later cd never assigns the new path automatically.
  rememberProjects(sp, folders) {
    let next;
    for (const w of sp) {
      const key = keyOf(w.machine);
      const data = (next ?? folders)[key];
      const id = data?.of?.[w.id];
      if (id === undefined || data.recorded?.[w.id] === id) continue;
      const project = this.projectOf(w.id);
      if (!project) continue;
      next ??= { ...folders };
      next[key] = assignFolder(data, w.id, id, project);
    }
    if (next) setShared(FOLDERS, next);
  }

  // Where each listed space is: folder id or null. A worktree goes with its main checkout.
  folderIndex(rows) {
    const all = this.renderFrame?.folders ?? shared(FOLDERS) ?? {};
    const places = this.renderFrame?.checkoutKeyBySpace;
    const at = new Map();
    const byRepo = new Map();
    // Keep only the previous pass. Worktree inheritance is resolved afresh below.
    const signature = JSON.stringify(all);
    const previous = this.folderMatches?.signature === signature ? this.folderMatches.entries : null;
    const entries = new Map();
    const match = ({ w, g }) => {
      const key = places?.get(w.id);
      const path = (key ? partsOf(key)[1] : w.folder) ?? "";
      const machine = w.machine ?? null;
      const project = projectKey(g ?? this.git[key], path);
      let entry = previous?.get(w.id);
      if (!entry || entry.path !== path || entry.machine !== machine || entry.project !== project) {
        entry = { path, machine, project, folder: folderFor(w.id, path, foldersOf(machine, all), project) };
      }
      entries.set(w.id, entry);
      return entry.folder;
    };
    for (const r of rows) {
      if (r.tree) continue;
      const f = match(r);
      at.set(r.w.id, f);
      if (r.g && !r.g.linked && !byRepo.has(r.g.repo)) byRepo.set(r.g.repo, f);
    }
    for (const r of rows) {
      if (!r.tree) continue;
      at.set(r.w.id, byRepo.has(r.g?.repo) ? byRepo.get(r.g.repo) : match(r));
    }
    this.folderMatches = { signature, entries };
    return at;
  }

  // What one machine's part of the list holds, in order: its folders with their rows, then the
  // rows in no folder. While the filter has words, folders without a match go and folded ones
  // open; with none, an empty folder still shows, so a space can be dropped on it.
  machinePlan(m, rows, at) {
    const all = this.renderFrame?.folders ?? shared(FOLDERS) ?? {};
    const mine = rows.filter((r) => (r.w.machine ?? null) === m);
    const filtering = Boolean(this.filterText?.());
    const folders = foldersOf(m, all)
      .list.map((f) => ({ f, members: mine.filter((r) => at.get(r.w.id) === f.id) }))
      .filter((x) => !filtering || x.members.length);
    const loose = mine.filter((r) => !at.get(r.w.id) || !folders.some((x) => x.f.id === at.get(r.w.id)));
    return { mine, folders, loose, open: (f) => filtering || !f.folded };
  }

  // The rows, under a header per machine once one isn't this computer; in each machine its
  // folders, then the spaces in none.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const at = this.folderIndex(rows);
    this.folderAt = at;
    this.treeIds = new Set(rows.filter((r) => r.tree).map((r) => r.w.id));
    // The shown space's group, so the list can scroll to it.
    this.shownGroup = null;
    // `under`, set by the lists view, adds rows beneath a space: its tabs and agents. A space
    // and its rows are one child of the list, so scrolling to it brings in all of them.
    const draw = (r, wrap) => {
      const group = wrap(
        collapsed
          ? this.compact(r, t)
          : v_flex()
              .flex_none()
              .child(this.row(r, t))
              .children(this.under?.(r) ?? []),
      );
      if (r.w.active) this.shownGroup = group;
      return group;
    };
    const remote = this.remoteMachines(rows);
    const body = (m, wrap, folded = false) => {
      if (folded) return { plan: { mine: rows.filter((r) => (r.w.machine ?? null) === m) }, out: [] };
      const plan = this.machinePlan(m, rows, at);
      const out = [];
      for (const { f, members } of plan.folders) {
        const first = out.length;
        out.push(wrap(this.folderHeader(f, m, members, t, collapsed)));
        // Expanded, a folder's spaces hang from a line under its tile.
        const line = collapsed ? wrap : (el) => wrap(div().flex_none().ml(16).pl(2).border_l_1().border_color(t.border).child(el));
        const fresh = `fold:${m ?? "local"}:${f.id}`;
        const inside = armed(fresh) ? (el) => appear(line(el), fresh) : line;
        if (plan.open(f)) {
          for (const r of members) {
            const group = draw(r, inside);
            // The indentation and nested tabs are drop targets too.
            if (this.folderDrag) {
              group.on_mouse_move((event, cx) => this.aimFolder(m, f.id, event, cx))
                .on_mouse_up("left", (_e, cx) => this.releaseFolder(m, f.id, cx));
            }
            out.push(group);
          }
        }
        const drag = this.folderDrag;
        if (drag && drag.m === m && drag.over === f.id && drag.id !== f.id) {
          const edge = out[drag.below ? out.length - 1 : first];
          edge.relative().child(div().id("folder-insertion").absolute().left(0).right(0).h(2).bg(t.accent)
            .when(drag.below, (line) => line.bottom(0))
            .when(!drag.below, (line) => line.top(0)));
        }
      }
      for (const r of plan.loose) out.push(draw(r, wrap));
      return { plan, out };
    };
    if (!remote.length) {
      if (this.machineLoading(null) && !rows.length) return [this.loadingRow(null, t, collapsed)];
      return body(null, (el) => el).out;
    }
    return [null, ...remote].flatMap((m) => this.machineGroup(m, t, collapsed, body));
  }

  // One machine: its header and, unless folded, its folders and spaces. Expanded, a faint line
  // in the machine's color runs down beside them; on the rail, a card holds the machine.
  machineGroup(m, t, collapsed, body) {
    const color = this.machineTone(m);
    const line = color && /^#[0-9a-f]{6}$/i.test(color) ? `${color}55` : t.border;
    const wrap = collapsed ? (el) => el : (el) => div().flex_none().ml(3).pl(5).border_l_1().border_color(line).child(el);
    const folded = this.folded.has(m);
    const { plan, out } = body(m, wrap, folded);
    const urgent = folded && this.sumAgents(plan.mine).blocked > 0;
    const head = this.machineHeader(m, t, collapsed, folded ? this.summary(plan.mine) : null, urgent);
    const login = collapsed ? null : this.loginRow(m, t);
    let items = [head, ...(login ? [login] : [])];
    if (!folded) {
      if (out.length) items.push(...out);
      else
        items.push(
          wrap(this.machineLoading(m) ? this.loadingRow(m, t, collapsed) : this.newSpaceRow(m, t, collapsed)),
        );
    }
    if (!collapsed) return items;
    const card = v_flex()
      .id(`machine-card-${m ?? "local"}`)
      .flex_none()
      .mb(6)
      .p(2)
      .gap(1)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(items);
    if (items.includes(this.shownGroup)) this.shownGroup = card;
    return [card];
  }

  // A machine's color for its icon, name and line: picked in its menu, else from its name.
  machineTone(m) {
    return machinePaint(machineColor(m, this.renderFrame?.machineColors ?? shared(MACHINE_COLORS_KEY) ?? {}));
  }

  // How many of these rows' agents work or need you, summed.
  sumAgents(list) {
    const sum = { working: 0, blocked: 0, done: 0 };
    for (const r of list) {
      const n = this.agentCounts(r.w.id);
      if (!n) continue;
      sum.working += n.working;
      sum.blocked += n.blocked;
      sum.done += n.done;
    }
    return sum;
  }

  // A folded machine's line: "3 spaces · 2 working · 1 needs you".
  summary(mine) {
    const n = this.sumAgents(mine);
    return [
      `${mine.length} space${mine.length === 1 ? "" : "s"}`,
      n.working ? `${n.working} working` : null,
      n.blocked ? `${n.blocked} need${n.blocked === 1 ? "s" : ""} you` : null,
    ]
      .filter(Boolean)
      .join(" \u00b7 ");
  }

  names() {
    return this.renderFrame?.names ?? displayNames();
  }

  // GPUI can end hover as soon as the button goes down. Keep the press until
  // release and use the whole destination group, including its spaces.
  aimFolder(m, id, event, cx) {
    const drag = this.folderDrag;
    if (!drag) return;
    const over = m === drag.m ? id : null;
    drag.bounds = event.bounds;
    const point = event.position;
    const moved = drag.moved || over !== drag.id || Boolean(point && drag.start &&
      Math.hypot(point.x - drag.start.x, point.y - drag.start.y) >= 5);
    if (drag.over === over && drag.moved === moved) return;
    drag.moved = moved;
    drag.over = over;
    drag.below = drag.order.indexOf(drag.id) < drag.order.indexOf(over);
    cx.notify();
  }

  releaseFolder(m, id, cx, header = null) {
    const drag = this.folderDrag;
    if (!drag) return;
    this.folderDrag = null;
    cx.stop_propagation();
    if (drag.m === m && id && drag.id !== id) {
      reorderFolder(m, drag.id, id);
    } else if (header && drag.m === m && drag.id === id && !drag.moved) {
      if (header.folded) arm(`fold:${m ?? "local"}:${id}`, cx);
      this.toggleFolder(m, id);
    }
    cx.notify();
  }

  cancelFolder(cx) {
    if (!this.folderDrag) return;
    this.folderDrag = null;
    cx.notify();
  }

  // Only the icon starts a drag. The full row remains a click and drop target.
  folderHeader(f, m, members, t, collapsed) {
    const drag = this.folderDrag;
    const target = drag && drag.m === m && drag.over === f.id && drag.id !== f.id;
    const source = drag?.m === m && drag.id === f.id;
    const hot = this.overFolder?.id === f.id && (this.overFolder.m ?? null) === m;
    const urgent = Boolean(f.folded) && this.sumAgents(members).blocked > 0;
    const hoverKey = `folder:${m ?? ""}:${f.id}`;
    const tile = div()
      .id(`folder-handle-${m ?? "local"}-${f.id}`)
      .cursor_grab()
      .when(Boolean(source), (el) => el.cursor_grabbing())
      .on_hover((inside, cx) => {
        if (inside) this.hotHandle = hoverKey;
        else if (this.hotHandle === hoverKey) this.hotHandle = null;
        cx.notify();
      })
      .on_mouse_down("left", (event, cx) => {
        cx.stop_propagation();
        this.folderClick = null;
        this.pressed = this.over = this.overFolder = null;
        const order = foldersOf(m).list.map((x) => x.id);
        this.folderDrag = { m, id: f.id, order, start: event.position, over: f.id, moved: false };
        cx.notify();
      })
      .size(18)
      .flex_none()
      .rounded(4)
      .bg(colorFill(f.color, t))
      .flex()
      .items_center()
      .justify_center()
      .child(Icon(this.hotHandle === hoverKey || source ? "grip-vertical" : "folder", 12).text_color("#ffffff"));
    const head = h_flex()
      .id(`folder-${m ?? "local"}-${f.id}`)
      .relative()
      .h(30)
      .flex_none()
      .rounded(7)
      .cursor_pointer()
      .items_center()
      .when(hot, (el) => el.bg(activeFill(t)).border_1().border_color(t.accent))
      .when(!hot, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(target), (el) => el.bg(activeFill(t)))
      .when(Boolean(source && drag.moved), (el) => el.opacity(0.5))
      .on_mouse_down("left", () => {
        this.folderClick = hoverKey;
      })
      .on_hover((h, cx) => {
        if (h) this.hot = hoverKey;
        else if (this.hot === hoverKey) this.hot = null;
        cx.notify();
      })
      .on_mouse_move((event, cx) => {
        if (this.folderDrag) return this.aimFolder(m, f.id, event, cx);
        const source = this.pressed !== null && spaces().find((s) => s.id === this.pressed);
        const fits = source && (source.machine ?? null) === m && !this.isTree(source.id);
        const next = fits ? { m, id: f.id } : null;
        if (JSON.stringify(next) === JSON.stringify(this.overFolder ?? null)) return;
        this.overFolder = next;
        if (fits) this.over = null;
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.folderDrag) return this.releaseFolder(m, f.id, cx, f);
        if (this.folderClick === hoverKey) {
          this.folderClick = null;
          if (f.folded) arm(`fold:${m ?? "local"}:${f.id}`, cx);
          this.toggleFolder(m, f.id);
          cx.notify();
          return;
        }
        if (this.pressed === null) return;
        if (hot) putInFolder(m, this.pressed, f.id, this.projectOf(this.pressed));
        this.pressed = this.over = this.overFolder = null;
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "myazin-sidebar",
          kind: "popup",
          frame: "none",
          width: 236,
          height: 330,
          props: { frame: true, view: "folder-menu", machine: m, folder: f.id },
        });
      });
    if (collapsed)
      return head
        .justify_center()
        .tooltip(`${this.names().name(f.name)} \u00b7 ${members.length}`)
        .child(this.marked(tile, urgent ? this.markDot(t.blocked, t) : null));
    return head
      .px(8)
      .gap(9)
      .child(tile)
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(this.names().name(f.name)))
      .when(urgent, (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.blocked)))
      .when(this.hot === hoverKey && this.pressed === null && !drag, (el) =>
        el.child(
          div()
            .id(`folder-new-${f.id}`)
            .flex_none()
            .px(4)
            .rounded(4)
            .text_color(t.dim)
            .tooltip("New space here")
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.newSpace(m, f.id);
            })
            .child(Icon("plus", 12)),
        ),
      )
      .child(div().flex_none().text_size(TEXT.label).text_color(t.dim).child(String(members.length)))
      .child(Icon(`chevron-${f.folded && !this.filterText?.() ? "right" : "down"}`, 11).text_color(t.dim));
  }

  toggleFolder(m, id) {
    changeFolders(m, (d) => ({ ...d, list: d.list.map((x) => (x.id === id ? { ...x, folded: !x.folded } : x)) }));
  }

  // A worktree row (it goes where its main checkout goes).
  isTree(id) {
    return Boolean(this.treeIds?.has(id));
  }

  // A small status dot in a rail item's top right corner.
  cornerDot(color, t) {
    return div().absolute().top(3).right(3).size(7).rounded(4).bg(color).border(1.5).border_color(t.chrome);
  }

  // A rail item's picture with a mark (a dot or a spinner) on its own top right corner, as an
  // app badge sits: a rail row spans the whole rail, so a mark on the row's corner drifts off.
  marked(picture, mark) {
    return div().relative().flex_none().child(picture)
      .when(Boolean(mark), (el) => el.child(div().absolute().top(-4).right(-4).child(mark)));
  }

  // The dot `marked` puts on a picture.
  markDot(color, t) {
    return div().size(7).rounded(4).bg(color).border(1.5).border_color(t.chrome);
  }

  // A new space, in a folder's start folder when it has one; the first space that appears on
  // that machine within a minute goes in the folder.
  newSpace(m, folderId) {
    const f = folderId ? foldersOf(m).list.find((x) => x.id === folderId) : null;
    const start = f?.start ? (m ? f.start : expandHome(f.start, home())) : null;
    if (folderId) this.adopting = { m, folder: folderId, before: new Set(spaces().map((s) => s.id)), until: Date.now() + 60000 };
    run("space.new", { machine: m ?? "", ...(start ? { folder: start } : {}) });
  }

  // From the tick: the new space a folder's + asked for goes in that folder.
  adopt(sp) {
    const want = this.adopting;
    if (!want) return;
    const made = sp.find((s) => !want.before.has(s.id) && (s.machine ?? null) === want.m);
    if (!made && Date.now() < want.until) return;
    this.adopting = null;
    if (made) putInFolder(want.m, made.id, want.folder, this.projectOf(made.id));
  }

  // From the tick: what a popup asked for (shared "myazin-sidebar.ask"), done here because a
  // popup's work ends when it closes.
  answerAsk(cx) {
    const ask = shared(ASK);
    if (!ask || ask.at === this.askedAt) return;
    this.askedAt = ask.at;
    setShared(ASK, null);
    if (ask.action === "new-space") this.newSpace(ask.machine ?? null, ask.folder ?? null);
    else if (ask.action === "update" || ask.action === "forget") this.machineAction(ask.machine, ask.action, cx);
  }

  // Update hc on a machine, or forget it; its header says what's under way.
  machineAction(name, action, cx) {
    if (!name || this.machineBusy.has(name)) return;
    this.machineBusy.set(name, action === "update" ? "Updating hc\u2026" : "Forgetting\u2026");
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", action === "update" ? "update" : "rm", name]);
        const last = String(r.stderr || r.stdout || "").trim().split("\n").pop()?.slice(0, 160) ?? "";
        if (r.code === 0)
          notify({ title: action === "update" ? `hc updated on ${name}` : `Forgot ${name}`, level: "success", timeout: 3000 });
        else notify({ title: action === "update" ? "Update failed" : "Forget failed", body: last, level: "error", timeout: 7000 });
      } catch (e) {
        notify({ title: "That didn't work", body: String(e?.message ?? e).slice(0, 200), level: "error", timeout: 7000 });
      } finally {
        this.machineBusy.delete(name);
        this.refreshMachines(cx);
        cx.notify();
      }
    });
  }

  newFolder(m) {
    openOverlay({
      mod: "myazin-sidebar",
      kind: "dialog",
      width: 470,
      height: 400,
      props: { view: "folder-dialog", machine: m, folder: newFolderId(), fresh: true },
    });
  }

  machineLoading(m) {
    const ms = this.renderFrame?.ms ?? machines();
    const sp = this.renderFrame?.sp ?? spaces();
    const layout = ms.find((k) => k.name === m)?.layout;
    return (
      layout === "loading" ||
      (!layout && this.machines.some((k) => k.name === m && k.state === "connected")) ||
      sp.some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
    );
  }

  loadingRow(m, t, collapsed) {
    return div()
      .id(`machine-loading-${m ?? "local"}`)
      .h(28)
      .flex_none()
      .px(8)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .child(collapsed ? "…" : "Loading…");
  }

  newSpaceRow(m, t, collapsed) {
    return h_flex()
      .id(`machine-new-${m ?? "local"}`)
      .h(28)
      .flex_none()
      .px(8)
      .gap(7)
      .items_center()
      .rounded(7)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(() => run("space.new", { machine: m ?? "" }))
      .child(Icon("plus", 12))
      .when(!collapsed, (el) => el.child("New space there"));
  }

  // A machine that was rebuilt or replaced: one click connects to the new one.
  rebuilt(machine) {
    return (
      machine?.state === "unreachable" &&
      /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "")
    );
  }

  // The command that fixes a machine waiting for a password or a host key.
  loginCommand(m) {
    const machine = this.machines.find((k) => k.name === m);
    return machine?.state === "needs_login" ? `hc machine login ${m}` : null;
  }

  // The row under a machine's header that needs a login, with the command to copy.
  loginRow(m, t) {
    const login = this.loginCommand(m);
    if (!login) return null;
    const shown = `hc machine login ${this.names().name(m)}`;
    return v_flex()
      .px(8)
      .pb(6)
      .gap(3)
      .flex_none()
      .child(div().text_size(TEXT.small).text_color(t.blocked).child("needs a login: run"))
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(shown).text_size(TEXT.small).text_color(t.muted).child(shown))
          .child(
            div()
              .id(`machine-login-copy-${m}`)
              .flex_none()
              .px(5)
              .py(2)
              .rounded(4)
              .text_size(TEXT.small)
              .text_color(t.foreground)
              .bg(t.raised)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                cx.write_to_clipboard(login);
                this.copiedLogin = login;
                cx.notify();
              })
              .child(this.copiedLogin === login ? "Copied" : "Copy"),
          ),
      );
  }

  // Replace the machine's profile with one for the core that answers there now.
  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false });
    state.busy = true;
    state.error = null;
    this.saveReconnecting();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try {
              error = JSON.parse(r.stdout || r.stderr).error?.message;
            } catch {
              /* The core's answer wasn't JSON: its text says what went wrong. */
            }
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.saveReconnecting();
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.saveReconnecting();
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  saveReconnecting() {
    try {
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    } catch {
      /* The state is kept in memory when it can't be saved. */
    }
  }

  machineHeader(m, t, collapsed, summary = null, urgent = false) {
    const machine = this.machines.find((k) => k.name === m);
    const repair = this.reconnecting[m];
    const connected = !m || machine?.state === "connected";
    const rebuilt = this.rebuilt(machine) || Boolean(repair);
    const login = this.loginCommand(m);
    const color = this.machineTone(m);
    const busy = m ? this.machineBusy.get(m) : null;
    const head = h_flex()
      .id(`machine-${m ?? "local"}`)
      .relative()
      .h(26)
      .flex_none()
      .px(collapsed ? 2 : 8)
      .gap(7)
      .items_center()
      .rounded(7)
      .text_size(TEXT.caption)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (collapsed && login) {
          run("app.settings", { section: "machines" });
          return;
        }
        if (!this.folded.delete(m)) this.folded.add(m);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "myazin-sidebar",
          kind: "popup",
          frame: "none",
          width: 272,
          height: m ? 330 : 250,
          props: { frame: true, view: "machine-menu", machine: m, state: machine?.state ?? null },
        });
      })
      .child(Icon(m ? "server" : "monitor", 13).when(Boolean(color), (el) => el.text_color(color)));
    if (collapsed) {
      const name = this.names().name(m) ?? "This computer";
      return head
        .justify_center()
        .tooltip(summary ? `${name} \u00b7 ${summary}` : name)
        .when(urgent, (el) => el.child(this.cornerDot(t.blocked, t)));
    }
    const line = head
      .child(
        div()
          .flex_1()
          .truncate()
          .font_semibold()
          .when(Boolean(color), (el) => el.text_color(color))
          .child(this.names().name(m) ?? "This computer"),
      )
      .when(Boolean(busy), (el) => el.child(div().flex_none().child(busy)))
      .when(!busy && !connected && !rebuilt && !login, (el) =>
        el.child(
          div()
            .flex_none()
            .child((machine?.state ?? "asleep").replace(/_/g, " ")),
        ),
      )
      // Rebuilt or replaced: one click connects to the core that answers there now.
      .when(rebuilt, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(3)
            .items_center()
            .child(div().max_w(140).truncate().child((!this.names().hidden && repair?.error) || "rebuilt ·"))
            .child(
              div()
                .id(`machine-connect-${m}`)
                .text_color(repair?.error ? t.blocked : t.muted)
                .hover((s) => s.text_color(t.foreground))
                .tooltip((!this.names().hidden && repair?.error) || "This machine was rebuilt or replaced. Click to connect to the new one.")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.reconnect(machine, cx);
                })
                .child(repair?.busy ? "Connecting…" : "Connect"),
            ),
        ),
      )
      // The core says the machine stops its agents when the connection ends.
      .when(machine?.keeps_running_after_logout === false, (el) =>
        el.child(
          div()
            .id(`machine-logout-${m}`)
            .flex_none()
            .text_color(t.blocked)
            .tooltip("Agents stop when you disconnect. Click for the fix.")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              openOverlay({ mod: "machine-add", kind: "dialog", width: 560 });
            })
            .child("⚠"),
        ),
      )
      .when(connected, (el) => el.child(this.machineAddButton(m, t)))
      .child(
        div()
          .size(6)
          .rounded_full()
          .flex_none()
          .bg(connected ? t.ansi2 : t.dim),
      )
      .child(Icon(`chevron-${this.folded.has(m) ? "right" : "down"}`, 11));
    if (!summary) return line;
    return v_flex()
      .flex_none()
      .child(line)
      .child(div().px(10).pb(4).text_size(TEXT.caption).text_color(t.dim).truncate().child(summary));
  }

  machineAddButton(m, t) {
    return div()
      .id(`machine-add-${m ?? "local"}`)
      .flex_none()
      .px(4)
      .rounded(4)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("space.new", { machine: m ?? "" });
      })
      .child("+");
  }

  // The branch, quietly beside the name. The space's own name goes without saying; main and
  // master too, unless the show_usual_branches setting is on.
  // With show_repo, the repository's name goes first ("repo · branch"): always, or only when
  // it differs from the space's own name ("different", the default), so no line says it twice.
  branchLabel(g, name, names = null) {
    if (!g) return "";
    const branch = g.branch === "(detached)" ? "detached" : (g.branch ?? "detached");
    const usual = USUAL_BRANCHES.has(branch) && !this.settings.show_usual_branches;
    const shownBranch = !usual && branch !== name ? branch : "";
    const mode = this.settings.show_repo;
    const repo = g.name && (mode === "always" || (mode === "different" && g.name.toLowerCase() !== name.toLowerCase())) ? g.name : "";
    const labels = names ? [names.name(repo), names.branch(shownBranch)] : [repo, shownBranch];
    return labels.filter(Boolean).join(" \u00b7 ");
  }

  branchName(g, name, t) {
    const branch = this.branchLabel(g, name, this.names());
    return div()
      .flex_1()
      .min_w(0)
      .truncate()
      .text_size(TEXT.caption)
      .text_color(t.dim)
      .when(Boolean(branch), (el) => el.tooltip(branch).child(branch));
  }

  showCounts(active) {
    return this.settings.ahead_behind === "all" || (this.settings.ahead_behind !== "off" && active);
  }

  gitTail(g, active, t) {
    const counts = this.showCounts(active);
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .text_size(TEXT.label)
      .text_color(t.dim)
      .when(counts && g?.ahead > 0, (el) => el.child(Badge(g.ahead, "arrow-up")))
      .when(counts && g?.behind > 0, (el) => el.child(Badge(g.behind, "arrow-down")));
  }

  // ── Expanded/compact rows and sidebar rendering ──────────────────────────

  row({ w, i, g, tree }, t) {
    // One row is lit: under the lists view, the focused agent beneath takes it.
    const lit = w.active && !this.quiet?.(w);
    const row = v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(lit, (el) => el.bg(activeFill(t)))
      .when(!lit, (el) => el.hover((s) => s.bg(t.hover)))
      .when((this.renderFrame?.sort ?? spaceSortOf()).id === "manual" && this.pressed === w.id && this.over !== w.id, (el) =>
        el.opacity(0.5),
      )
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menu(w, g);
      })
      .child(this.rowTitle(w, g, tree, t));
    if (this.pressed !== null && this.over === w.id && this.pressed !== w.id && (this.renderFrame?.sort ?? spaceSortOf()).id === "manual")
      row.child(this.dropLine(w, t));
    const dragged = this.withDragging(row, w);
    // Nested under the lists view, a worktree hangs from its main space's line.
    if (!(tree && this.under)) return dragged;
    return h_flex().child(Rail(tree.startsWith("└") ? "└" : "├", 14)).child(dragged.flex_1().min_w(0));
  }

  // Where the dragged space would land.
  dropLine(w, t) {
    const sp = this.renderFrame?.sp ?? spaces();
    const from = sp.findIndex((s) => s.id === this.pressed);
    const to = sp.findIndex((s) => s.id === w.id);
    return div()
      .absolute()
      .left(0)
      .right(0)
      .h(2)
      .bg(t.accent)
      .when(from < to, (line) => line.bottom(0))
      .when(from > to, (line) => line.top(0));
  }

  // Press to select or start a drag; spaces only move within their machine. Dropped on a row,
  // a space takes that row's place in Herdr's order (Manual only) and goes in that row's
  // folder, or out of any when the row is in none. A worktree goes where its checkout goes.
  // The space's id is kept, not its place: the list may change under the press.
  withDragging(row, w) {
    return row
      .on_mouse_down("left", () => {
        this.folderDrag = this.folderClick = null;
        this.pressed = w.id;
        this.over = w.id;
        this.overFolder = null;
      })
      .on_mouse_move((event, cx) => {
        if (this.folderDrag) return this.aimFolder(w.machine ?? null, this.folderAt?.get(w.id), event, cx);
        if (this.pressed === null) return;
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over || this.overFolder) {
          this.over = over;
          this.overFolder = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.folderDrag) return this.releaseFolder(w.machine ?? null, this.folderAt?.get(w.id), cx);
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        this.overFolder = null;
        if (from !== null && over === w.id && from !== w.id) {
          // Herdr's own place of the target, not the row's: a worktree hangs
          // under its main space in the list, but keeps its own place in Herdr.
          const index = spaces().findIndex((s) => s.id === w.id);
          if (spaceSortOf().id === "manual" && index !== -1) run("space.move", { id: from, index: index + 1 });
          const to = this.folderAt?.get(w.id) ?? null;
          if (!this.isTree(from) && (this.folderAt?.get(from) ?? null) !== to) putInFolder(w.machine ?? null, from, to ?? "", this.projectOf(from));
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      });
  }

  // While a space in a folder is dragged: a place at the end of the list that takes it out.
  dropOut(t) {
    const from = this.pressed;
    if (from === null || this.isTree(from) || !this.folderAt?.get(from)) return null;
    if (this.over === from && !this.overFolder) return null;
    const source = spaces().find((s) => s.id === from);
    const hot = this.overFolder === "out";
    return div()
      .id("spaces-drop-out")
      .mt(6)
      .h(34)
      .flex_none()
      .rounded(7)
      .border_1()
      .border_dashed()
      .border_color(hot ? t.accent : t.border)
      .text_color(hot ? t.foreground : t.dim)
      .text_size(TEXT.small)
      .flex()
      .items_center()
      .justify_center()
      .on_mouse_move((_e, cx) => {
        if (this.overFolder === "out") return;
        this.overFolder = "out";
        this.over = null;
        cx.notify();
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.overFolder === "out" && source) putInFolder(source.machine ?? null, from, "", this.projectOf(from));
        this.pressed = null;
        this.over = null;
        this.overFolder = null;
        cx.notify();
      })
      .child("Drop here to take it out of its folder");
  }

  rowTitle(w, g, tree, t) {
    const name = this.names().name(w.name);
    return h_flex()
      .gap(9)
      .items_center()
      .when(Boolean(tree && !this.under), (el) => el.pl(22))
      .child(this.spacePicture(w, tree, t))
      .child(
        div().flex_initial().min_w(48).truncate().tooltip(name).text_color(t.foreground).child(name),
      )
      .child(this.branchName(g, w.name, t))
      .child(this.gitTail(g, w.active, t))
      .when(Boolean(this.containers), (el) => el.children(this.containers.stacks(w.id).map((s) => this.containers.button(w.id, s, t))))
      .when(this.settings.row_agents !== "badge", (el) => el.child(this.agentTail(w, t)));
  }

  // The space's agents at the right end (settings.row_agents): a spinner while any works, a
  // red count of those that need you, and with "all" a dot for those that finished unseen.
  agentTail(w, t) {
    const mode = this.settings.row_agents;
    const n = mode === "off" ? null : this.agentCounts(w.id);
    return h_flex()
      .flex_none()
      .gap(5)
      .items_center()
      .when(Boolean(n?.working), (el) => el.child(Icon("spinner", 12).text_color(t.working).spin(900)))
      .when(Boolean(n?.blocked), (el) =>
        el.child(
          div()
            .flex_none()
            .h(16)
            .min_w(16)
            .px(4)
            .flex()
            .items_center()
            .justify_center()
            .rounded(4)
            .bg(`${t.blocked}26`)
            .text_size(TEXT.badge)
            .font_semibold()
            .text_color(t.blocked)
            .tooltip(n.blocked === 1 ? "An agent needs you" : `${n.blocked} agents need you`)
            .child(String(n.blocked)),
        ),
      )
      .when(mode === "all" && Boolean(n?.done), (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)));
  }

  // { working, blocked, done } for one space, from the render's snapshot when there is one.
  agentCounts(id) {
    const all = this.renderFrame?.agentCounts ?? countAgents(agents());
    return all.get(id) ?? null;
  }

  // The space's letter on its color; the color is picked in the space's menu (myazin-menu).
  avatar(w, t) {
    const color = (this.renderFrame?.colors ?? shared("space.colors") ?? {})[w.id] ?? "ansi6";
    return h_flex()
      .size(18)
      .flex_none()
      .rounded(4)
      .bg(colorFill(color, t))
      .items_center()
      .justify_center()
      .text_size(TEXT.avatar)
      .font_bold()
      .text_color("#ffffff")
      .child([...this.names().name(w.name)][0]?.toUpperCase() ?? "?");
  }

  // Same priority as the Agents list. Idle counts use a neutral slate background.
  spacePicture(w, tree, t, rail = false) {
    const picture = tree ? Icon(rail ? "git-branch" : "branch", 13).text_color(t.dim) : this.avatar(w, t);
    const n = this.agentCounts(w.id);
    if (!n || this.settings.row_agents === "off") return picture;
    const state = n.blocked ? "blocked" : n.done ? "done" : n.working ? "working" : "idle";
    const color = t[state] ?? t.dim;
    if (this.settings.row_agents !== "badge") {
      if (!rail) return picture;
      const mark = n.working && state === "working" ? Icon("spinner", 9).text_color(color).spin(900)
        : state === "idle" ? null : this.markDot(color, t);
      return this.marked(picture, mark);
    }
    const idle = state === "idle";
    const fill = t.background?.slice(0, 7) ?? "#14191e";
    const badge = h_flex().id(`agents-count-${w.id}`).h(14).min_w(14).px(2).rounded_full().shadow_sm()
      .items_center().justify_center().text_size(TEXT.badge).font_semibold()
      .bg(idle ? "#60718a" : color)
      .text_color(idle ? "#ffffff" : fill)
      .tooltip(`${n.total} agent${n.total === 1 ? "" : "s"} · ${n.blocked} blocked · ${n.done} done · ${n.working} working`)
      .child(String(n.total));
    return div().relative().flex_none().child(picture).child(div().absolute().top(-5).right(-6).child(badge));
  }

  compact({ w, tree, g }, t) {
    return h_flex()
      .id(`space-${w.id}`)
      .relative()
      .h(30)
      .flex_none()
      .rounded(7)
      .items_center()
      .justify_center()
      .cursor_pointer()
      .tooltip(this.names().name(w.name))
      .when(w.active, (el) => el.bg(activeFill(t)))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menu(w, g);
      })
      .child(this.spacePicture(w, tree, t, true));
  }

  // Share avatar colors with Herdr's own space menus. Do this during data
  // synchronization, never render: setShared itself schedules a redraw.
  updateColors(sp) {
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const ids = new Set(sp.map((p) => p.id));
    const colors = shared("space.colors") ?? {};
    const kept = Object.create(null);
    const uses = new Map(palette.map((c) => [c, 0]));
    let changed = false;
    for (const [id, color] of Object.entries(colors)) {
      if (!ids.has(id)) {
        changed = true;
        continue;
      }
      kept[id] = color;
      if (uses.has(color)) uses.set(color, uses.get(color) + 1);
    }
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const color = palette.reduce((best, c) => (uses.get(c) < uses.get(best) ? c : best));
      kept[p.id] = color;
      uses.set(color, uses.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
  }

  collapsed() {
    return narrow(this);
  }

  // Build one host snapshot per render pass so row helpers do not re-copy panes().
  createFrame(seed = {}) {
    const sp = seed.sp ?? spaces();
    const ps = seed.ps ?? panes();
    const { checkoutKeyBySpace } = checkoutSnapshot(sp, ps);
    return {
      names: seed.names ?? displayNames(),
      sp,
      ps,
      ms: machines(),
      sort: spaceSortOf(),
      colors: shared("space.colors") ?? {},
      folders: shared(FOLDERS) ?? {},
      machineColors: shared(MACHINE_COLORS_KEY) ?? {},
      checkoutKeyBySpace,
      agentCounts: this.settings.row_agents === "off" ? new Map() : countAgents(seed.agents ?? agents()),
    };
  }

  // Always overwrite any stale renderFrame left behind by an interrupted pass.
  withFrame(fn, frame = null) {
    const current = frame ?? this.createFrame();
    this.renderFrame = current;
    try {
      return fn(current);
    } finally {
      if (this.renderFrame === current) this.renderFrame = null;
    }
  }

  render() {
    const t = theme();
    return this.withFrame(() => {
      const collapsed = this.collapsed();
      return v_flex()
        .id("myazin-sidebar-root")
        .size_full()
        .min_h(0)
        .bg(t.chrome)
        .text_size(TEXT.body)
        .on_size_change((size, cx) => this.resized(size, cx))
        .child(this.headerAndFilter(t, collapsed))
        .child(this.renderBody(t, collapsed));
    });
  }

  resized(size, cx) {
    resizeSidebar(this, size, cx);
  }

  newSpaceButton() {
    return IconButton({
      id: "space-new",
      icon: "plus",
      label: "New space",
      iconSize: 14,
      muted: true,
      onClick: () => run("space.new"),
    });
  }

  // Over this list: the filter button, then New space; the sort and New folder are in the
  // list's right-click menu (views/popups.js ListMenu). The lists view's tab bar, which has
  // no such menu, keeps the sort beside New space.
  headerButtons(collapsed = false, withFilter = false) {
    return h_flex()
      .gap(2)
      .items_center()
      .when(!collapsed && withFilter && this.settings.filter !== "off", (el) => el.child(this.filterButton()))
      .when(!collapsed && !withFilter, (el) => el.child(this.sortMenu()))
      .child(this.newSpaceButton());
  }

  // Shows or hides the filter field. Dim while hidden, bright while shown.
  filterButton() {
    const shown = this.filterShown;
    return IconButton({
      id: "space-filter-toggle",
      icon: "funnel",
      label: shown ? "Hide filter" : "Filter spaces",
      iconSize: 12,
      muted: !shown,
      onClick: (cx) => {
        // A press on the button blurs an empty field first, which hides it; that press
        // meant "close", so it doesn't open the field again.
        if (!shown && Date.now() - (this.filterClosedAt ?? 0) < 400) return;
        this.setFilterShown(!shown);
        if (!shown) cx.timer.after(16, (cx) => {
          this.filter.focus();
          cx.notify();
        });
        cx.notify();
      },
    });
  }

  // A hidden filter filters nothing: hiding it empties it.
  setFilterShown(shown) {
    if (this.filterShown === shown) return;
    this.filterShown = shown;
    if (!shown) this.filter.set_value("");
  }

  sortMenu() {
    const sort = this.renderFrame?.sort ?? spaceSortOf();
    return Menu({
      id: "space-sort-menu",
      open: this.sortOpen,
      focus: this.sortFocus,
      onOpenChange: (open, cx) => {
        this.sortOpen = open;
        cx.notify();
      },
      trigger: IconButton({
        id: "space-sort",
        icon: sort.icon,
        label: `Sort spaces: ${sort.label}`,
        iconSize: 14,
        muted: true,
      }),
      children: [
        // No heading, as in every Myazin menu: each row says it sorts.
        ...SPACE_SORTS.map((s) =>
          MenuOption({
            id: `space-sort-${s.id}`,
            icon: s.icon,
            label: `Sort: ${s.label}`,
            selected: s.id === sort.id,
            onClick: (cx) => {
              setShared("spaces.sort", s.id);
              this.sortOpen = false;
              cx.notify();
            },
          }),
        ),
      ],
    });
  }

  listMenu() {
    openOverlay({ mod: "myazin-sidebar", kind: "popup", frame: "none", width: 216, height: 240, props: { frame: true, view: "list-menu" } });
  }

  // On the rail only the + is left.
  header(t, collapsed) {
    return h_flex()
      .h(31)
      .on_mouse_down("right", () => this.listMenu())
      .pl(collapsed ? 0 : 16)
      .pr(collapsed ? 0 : 10)
      .items_center()
      .when(collapsed, (el) => el.justify_center())
      .when(!collapsed, (el) => el.justify_between())
      .text_size(TEXT.label)
      .text_color(t.dim)
      .when(!collapsed, (el) => el.child("Spaces"))
      .child(this.headerButtons(collapsed, true));
  }

  // The header and, unless folded to the rail or turned off, the filter under it.
  headerAndFilter(t, collapsed) {
    const filter = !collapsed && this.settings.filter === "always";
    // The field slides open and shut: always drawn while the filter is on, its height and
    // opacity change and Herdr animates them (FILTER_MOTION).
    const open = filter && this.filterShown;
    return v_flex()
      .flex_none()
      .child(this.header(t, collapsed))
      .when(filter, (el) =>
        el.child(
          div()
            .id("spaces-filter-slide")
            .flex_none()
            .overflow_hidden()
            .h(open ? FILTER_HEIGHT : 0)
            .opacity(open ? 1 : 0)
            .transition("height", FILTER_MOTION)
            .transition("opacity", FILTER_MOTION)
            .child(this.filterRow(t)),
        ),
      );
  }

  // The filter field (settings.filter "always"); Esc empties it, Enter shows the first match.
  filterRow(t) {
    return h_flex()
      .id("spaces-filter")
      .flex_none()
      .px(8)
      .pb(6)
      .gap(4)
      .items_center()
      .on_key_down((event, cx) => {
        if (event.keystroke !== "escape" || !this.filterText()) return;
        this.filter.set_value("");
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        Input.new(this.filter)
          .id("spaces-filter-input")
          .flex_1()
          .min_w(0)
          .h(28)
          .px(10)
          .rounded(7)
          .border(fieldLine())
          .border_color(fieldBorder(t, this.filterFocused))
          .text_size(TEXT.small)
          .text_color(t.foreground),
      );
  }

  filterText() {
    return this.settings.filter === "off" || !this.filterShown ? "" : (this.filter?.value().trim().toLowerCase() ?? "");
  }

  showFirstMatch(cx) {
    const first = this.visibleIds()[0];
    if (first) run("space.select", { id: first });
    cx.notify();
  }

  // Space ids in the order the list shows them: sorted, nested, filtered, folded machines left out.
  visibleIds() {
    const rows = this.ordered();
    const at = this.folderIndex(rows);
    const remote = this.remoteMachines(rows);
    const ids = [];
    for (const m of [null, ...remote]) {
      if (remote.length && this.folded.has(m)) continue;
      const plan = this.machinePlan(m, rows, at);
      for (const { f, members } of plan.folders) if (plan.open(f)) ids.push(...members.map((r) => r.w.id));
      ids.push(...plan.loose.map((r) => r.w.id));
    }
    return ids;
  }

  // The next or previous space as listed, wrapping round.
  step(by) {
    const ids = this.visibleIds();
    if (!ids.length) return;
    const at = ids.indexOf(spaces().find((s) => s.active)?.id);
    const next = at < 0 ? (by > 0 ? 0 : ids.length - 1) : (at + by + ids.length) % ids.length;
    run("space.select", { id: ids[next] });
  }

  renderBody(t, collapsed) {
    const rows = [...(this.above?.() ?? []), ...this.grouped(t, collapsed)];
    this.revealShown(rows);
    return v_flex()
      .id("spaces-list")
      .flex_1()
      .min_h(0)
      .px(8)
      .pb(14)
      .overflow_y_scrollbar()
      .mode("always")
      .on_mouse_down("left", () => {
        this.clickedAt = Date.now();
      })
      .when(Boolean(this.folderDrag), (el) => el
        .on_window_mouse_move((event, cx) => {
          if (event.pressed_button !== "left") this.cancelFolder(cx);
        })
        .on_window_mouse_up("left", (event, cx) => {
          // Let the row handle the release first. If a child consumed it, only
          // commit inside both the list and the last hovered destination.
          const drag = this.folderDrag;
          if (!drag) return;
          const { x, y } = event.position;
          const inside = (box) => box && x >= box.x && x < box.x + box.width &&
            y >= box.y && y < box.y + box.height;
          cx.timer.after(0, (cx) => {
            if (this.folderDrag !== drag) return;
            if (drag.over && drag.over !== drag.id && inside(event.bounds) && inside(drag.bounds))
              reorderFolder(drag.m, drag.id, drag.over);
            this.cancelFolder(cx);
          });
        }))
      .on_mouse_up("left", (_e, cx) => {
        this.folderClick = null;
        this.pressed = null;
        this.over = null;
        this.overFolder = null;
        cx.notify();
      })
      .on_hover((h, cx) => {
        if (h || this.pressed === null) return;
        this.pressed = null;
        this.over = null;
        this.overFolder = null;
        cx.notify();
      })
      // A right click on the list's empty space, below or between the rows (they stop
      // their own clicks), opens its menu: New space, New folder, the sort.
      .on_mouse_down("right", () => this.listMenu())
      .track_scroll(this.listScroll)
      .when(collapsed, (el) => el.px(4).gap(1))
      .children(rows)
      .when(!collapsed, (el) => {
        const out = this.dropOut(t);
        return out ? el.child(out) : el;
      });
  }

  body(t, collapsed, frame = null) {
    return this.withFrame(() => this.renderBody(t, collapsed), frame);
  }

  // Once per change of the shown space, as from a key: scroll its group (its row, then its tabs
  // and agents) into view. The host scrolls as little as it can, so a group above lands with
  // the space's row at the top and one below with its last row at the bottom; a group already
  // on screen stays put. A change from a press in the list doesn't scroll. A space that isn't
  // listed, as in a folded machine, waits until it is.
  revealShown(rows) {
    const sp = this.renderFrame?.sp ?? spaces();
    const shown = sp.find((s) => s.active)?.id ?? null;
    if (shown !== this.lastShown) {
      this.lastShown = shown;
      this.revealing = shown !== null && Date.now() - this.clickedAt > CLICK_MS;
    }
    if (!this.revealing || !this.shownGroup) return;
    const at = rows.indexOf(this.shownGroup);
    if (at === -1) return;
    this.revealing = false;
    this.listScroll.scroll_to_item(at);
  }
}

// The tick's Git, watch and machine work, and the order of the rows, live beside this file.
Object.assign(Spaces.prototype, gitMethods, orderMethods);
