// Idle agents marked unread, in shared "myazin-sidebar.unread":
//
//   { address: { left } }   left: another pane has had the focus since the mark
//
// The agents list draws a marked idle agent as done: its check mark, the Done section, its
// place. Herdr's own status doesn't change, so the tab bar and the spaces rows still show it
// idle. A mark goes once it has served (settle): the agent was opened again after the focus
// had been elsewhere, it started working, or it has been gone ten seconds while its machine's
// layout was readable. Idea from mark-agents-unread (stefanoginella/herdr-powertools), code ours.
import { shared, setShared, agents, machines } from "herdr";

export const UNREAD_KEY = "myazin-sidebar.unread";
// How long a marked agent must be missing, its machine's layout readable, before its mark goes.
const GONE_MS = 10000;

export function unreadMarks() {
  const m = shared(UNREAD_KEY);
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}

const isMarked = (address) => Boolean(unreadMarks()[address]);

// Only an idle agent: a working one will say so itself when it ends.
function markUnread(address) {
  const a = agents().find((x) => x.address === address);
  if (a?.status !== "idle" || isMarked(address)) return;
  setShared(UNREAD_KEY, { ...unreadMarks(), [address]: { left: false } });
}

function markRead(address) {
  if (!isMarked(address)) return;
  const m = { ...unreadMarks() };
  delete m[address];
  setShared(UNREAD_KEY, m);
}

export const toggleUnread = (address) => (isMarked(address) ? markRead(address) : markUnread(address));

// The marks, less the ones that have served; writes the store only when something changed.
// `missing`: marked address -> since when it hasn't been listed, kept by the caller;
// `focus`: focused(), as the caller read it.
export function settleUnread(list, now, missing, focus) {
  const all = unreadMarks();
  if (!Object.keys(all).length) return all;
  const by = new Map(list.map((a) => [a.address, a]));
  const at = focus?.pane;
  let next = null;
  for (const [address, m] of Object.entries(all)) {
    const a = by.get(address);
    let keep = m;
    if (!a) {
      const machine = address.includes("/") ? address.split("/")[0] : null;
      const ready = machines().some((x) => x.name === machine && x.layout === "ready");
      // Only time with the layout readable counts: a reconnecting machine lists nothing yet.
      if (!ready) delete missing[address];
      else if (now - (missing[address] ??= now) >= GONE_MS) keep = null;
    } else {
      delete missing[address];
      if (a.status !== "idle" || (a.focused && m.left)) keep = null;
      else if (!m.left && !a.focused && at && at !== a.pane) keep = { left: true };
    }
    if (keep === m) continue;
    next ??= { ...all };
    if (keep) next[address] = keep;
    else {
      delete next[address];
      delete missing[address];
    }
  }
  if (next) setShared(UNREAD_KEY, next);
  return next ?? all;
}

// The list as drawn: a marked idle agent reads as done, with `unread` set.
export function withUnread(list, marks) {
  return list.map((a) => (a.status === "idle" && marks[a.address] ? { ...a, status: "done", unread: true } : a));
}
