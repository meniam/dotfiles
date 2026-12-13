// The Changes list from the keyboard and the right-click menu, as the file tree has them
// (views/keys.js, views/context-menu.js in Myazin Files). A click on a row, or the
// `changes` command, gives the list the keyboard; a lavender marker shows the row the keys
// act on, by its key, so it survives a refresh.
//   ↑ ↓ (j k), Page Up/Down, Home, End: move. → (l): open a group or folder, else step in.
//   ← (h): close it, else step out. Enter: a file's diff, a group or folder opens or closes.
//   Space: stage or unstage the row (a file, a folder, a whole group). Esc: hide the marker.
//   /: the search row (views/search.js).

const PAGE = 10;

// How deep an item sits: groups at 0, the rows inside them deeper (rowItems' nest).
const depthOf = (item) => (item.kind === "group" ? 0 : item.kind === "folder" ? item.row.depth : item.kind === "stash" ? 1 : item.depth ?? 1);
// The path a row stands for, relative to the repository, or null.
const pathOf = (item) => (item.kind === "file" ? item.file.path : item.kind === "folder" ? item.row.path : null);
const STAGE = { unstaged: "stage", staged: "unstage" };

export const changesKeyMethods = {
  // After a frame: when the command switches the panel to Changes, the list isn't drawn yet,
  // and a handle no element tracks takes no focus.
  focusChanges(cx) {
    cx.notify();
    cx.timer.after(16, (cx) => {
      this.changesFocus?.focus();
      if (!this.changeCursor || !this.changeItemsByKey?.has(this.changeCursor)) this.changeCursor = this.changeList?.[0]?.key ?? null;
      cx.notify();
    });
  },

  moveChangeCursor(step, cx) {
    const items = this.changeList ?? [];
    if (!items.length) return;
    const at = items.findIndex((item) => item.key === this.changeCursor);
    this.markChange(at === -1 ? (step > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, at + step)), cx);
  },

  markChange(index, cx) {
    const items = this.changeList ?? [];
    if (!items[index]) return;
    this.changeCursor = items[index].key;
    this.changesScroll?.scroll_to_item(index);
    cx.notify();
  },

  // Opens or closes a group or folder; true when the item is one.
  toggleChangeItem(item, cx) {
    if (item.kind === "group") this.toggleGroup(item.scope, cx);
    else if (item.kind === "folder") this.toggleFolder(item.scope, item.row.path, cx);
    else return false;
    return true;
  },

  changesKey(event, cx) {
    const items = this.changeList ?? [];
    const at = items.findIndex((item) => item.key === this.changeCursor);
    const item = items[at];
    const open = item && (item.kind === "group" || item.kind === "folder") ? !(item.collapsed ?? item.closed) : false;
    switch (event.keystroke) {
      case "down":
      case "j":
        this.moveChangeCursor(1, cx);
        break;
      case "up":
      case "k":
        this.moveChangeCursor(-1, cx);
        break;
      case "pagedown":
        this.moveChangeCursor(PAGE, cx);
        break;
      case "pageup":
        this.moveChangeCursor(-PAGE, cx);
        break;
      case "home":
        this.markChange(0, cx);
        break;
      case "end":
        this.markChange(items.length - 1, cx);
        break;
      case "right":
      case "l":
        if (!item || (item.kind !== "group" && item.kind !== "folder")) return;
        if (!open) this.toggleChangeItem(item, cx);
        else if (items[at + 1] && depthOf(items[at + 1]) > depthOf(item)) this.moveChangeCursor(1, cx);
        break;
      case "left":
      case "h": {
        if (!item) return;
        if (open) {
          this.toggleChangeItem(item, cx);
          break;
        }
        // Out to the nearest row above that holds this one.
        const depth = depthOf(item);
        for (let i = at - 1; i >= 0; i--)
          if (depthOf(items[i]) < depth) {
            this.markChange(i, cx);
            break;
          }
        break;
      }
      case "enter":
        if (!item) return;
        if (!this.toggleChangeItem(item, cx) && item.kind === "file") {
          this.pick(item.file, item.scope, cx);
          this.markSeen(item.file, item.scope, cx);
        }
        break;
      case "space": {
        if (!item) return;
        const action = STAGE[item.scope];
        if (!action) return;
        // A filtered group shows only some of its files, and Stage all would take every one.
        if (item.kind === "group" && this.changeWords().length) return;
        // A group's header stages or unstages all of it, as its button does.
        this.indexAction(action, item.kind === "group" ? null : pathOf(item), cx);
        break;
      }
      case "/":
        if (!this.openSearch(cx)) return;
        break;
      case "escape":
        if (!this.changeCursor) return;
        this.changeCursor = null;
        break;
      default:
        return;
    }
    cx.stop_propagation();
    cx.notify();
  },

  // A right press on a file or folder: Myazin Files' menu for it (views/context-menu.js),
  // with Stage or Unstage and Show diff. The menu asks this copy to stage through shared
  // state (actions/fileops.js followGitAsk).
  changeMenu(key, event, cx) {
    const item = this.changeItemsByKey?.get(key);
    const host = this.hostFiles;
    const path = item && pathOf(item);
    // Any row keeps the press from the empty space's menu; a group or stash has none.
    if (item) cx.stop_propagation();
    if (!host || !path || !this.root) return;
    this.changeCursor = key;
    const dir = item.kind === "folder";
    const status = item.kind === "file" ? (item.scope === "staged" ? item.file.stagedStatus : item.scope === "unstaged" ? item.file.unstagedStatus : item.file.status) : null;
    host.showRowMenu(
      {
        path: `${this.root}/${path}`,
        root: host.root ?? this.root,
        on: this.on ?? null,
        top: this.root,
        dir,
        relative: path,
        changed: item.scope !== "committed",
        staged: item.scope === "staged",
        git: { scope: item.scope, path, stage: STAGE[item.scope] ?? null },
        // A deleted file has nothing left to open, edit or send.
        missing: status === "D",
      },
      event,
      cx,
    );
  },

  // A right press on the list's empty space: the header's "⋮" menu, at the click.
  changesSpaceMenu(event, cx) {
    const host = this.hostFiles;
    if (!host || !this.root) return;
    host.showRowMenu(
      {
        changes: true,
        path: null,
        root: host.root ?? this.root,
        top: this.root,
        on: this.on ?? null,
        view: this.view,
        diffLayout: this.diffLayout,
        loading: Boolean(this.loading || this.refreshSpinning),
        hasStaged: this.files.some((f) => f.staged),
        hasRemote: Boolean(this.sync?.remote),
      },
      event,
      cx,
    );
  },
};
