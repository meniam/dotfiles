// Which tab is the diff tab. Since Files and Git became one mod, a file viewer's tab and the
// diff tab are both "myazin-files" panes, and panes() can't tell them apart (Herdr gives
// no props). So the diff tab records its id in shared("myazin-git.diff-tabs")[space].tab,
// and file viewers record theirs in shared("myazin-files.viewers"); each side skips the
// other's tabs.
import { focused, panes, shared, setShared, spaces } from "herdr";

const MOD = "myazin-files";
const DIFF_TABS = "myazin-git.diff-tabs";

const modTabs = (space) => {
  const ids = new Set((space?.tabs ?? []).map((t) => t.id));
  return new Set(panes().filter((p) => p.mod === MOD && ids.has(p.tab)).map((p) => p.tab));
};

// Tabs held by file viewers, anywhere.
export const viewerTabs = () =>
  new Set(
    Object.values(shared("myazin-files.viewers") ?? {})
      .map((v) => v?.tab)
      .filter(Boolean),
  );

// Tabs held by diff tabs, anywhere.
export const diffTabs = () =>
  new Set(
    Object.values(shared(DIFF_TABS) ?? {})
      .map((e) => e?.tab)
      .filter(Boolean),
  );

// The diff tab of a space (an id or a space object), or null. A recorded tab that still
// exists wins; without one (after a restart, before the tab claims itself), a mod tab no
// file viewer holds.
export function diffTabIn(space) {
  const s = typeof space === "string" ? spaces().find((x) => x.id === space) : space;
  if (!s) return null;
  const mine = modTabs(s);
  const recorded = (shared(DIFF_TABS) ?? {})[s.id]?.tab;
  if (recorded) return mine.has(recorded) ? recorded : null;
  const viewers = viewerTabs();
  return [...mine].find((t) => !viewers.has(t)) ?? null;
}

// Run by the diff tab's own copy: the focused tab of its space becomes the diff tab when
// it's one of this mod's tabs that no file viewer holds. Done until it has a live tab.
export function claimDiffTab(spaceId) {
  const entries = shared(DIFF_TABS) ?? {};
  const entry = entries[spaceId];
  const s = spaces().find((x) => x.id === spaceId);
  if (!s) return;
  const mine = modTabs(s);
  if (entry?.tab && mine.has(entry.tab)) return;
  const tab = focused()?.tab;
  if (!tab || !mine.has(tab) || viewerTabs().has(tab)) return;
  setShared(DIFF_TABS, { ...entries, [spaceId]: { ...entry, tab } });
}
