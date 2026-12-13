// Tabs by recent use (MRU), without Herdr: the bar hands it tab ids, so it runs under `node`
// (tests/recent.test.mjs).
//
// `recent` lists tab ids, the one shown last first. A switch is a run of quick presses: the first
// goes to the tab used before this one, each press within the run's window (tabs.recent_delay,
// SESSION_MS by default) goes one tab further back in the order the run started with. Tabs shown during a run aren't recorded; when the presses
// stop, the tab you stopped on comes first, and a single press toggles between two tabs.

export const MAX_RECENT = 100;
export const SESSION_MS = 800; // The default window between presses of one run.

/** `recent` with `id` first. The same array when it already is. */
export function touch(recent, id) {
  if (!id || recent[0] === id) return recent;
  return [id, ...recent.filter((x) => x !== id)].slice(0, MAX_RECENT);
}

/** Every open tab (`existing`, ids in bar order): `current` first, then the used ones from the
 *  most recent, then those never shown yet in bar order. Closed tabs drop out. */
export function ordered(recent, existing, current) {
  const open = new Set(existing);
  const used = recent.filter((id) => open.has(id) && id !== current);
  const seen = new Set(used);
  const rest = existing.filter((id) => !seen.has(id) && id !== current);
  return [...(current && open.has(current) ? [current] : []), ...used, ...rest];
}

export const active = (session, now) => Boolean(session && now - session.at <= (session.ms ?? SESSION_MS));

/** One press: `by` 1 goes back in use, -1 forward. Returns the run and the tab to show, or a null
 *  target when there is nothing to switch to. A press more than `ms` after the last starts a new run. */
export function cycle(session, recent, existing, current, by, now, ms = SESSION_MS) {
  const run = active(session, now) ? { ...session } : { order: ordered(recent, existing, current), index: 0 };
  run.ms = ms;
  const n = run.order.length;
  if (n < 2) return { session: null, target: null };
  run.index = (((run.index + by) % n) + n) % n;
  run.at = now;
  return { session: run, target: run.order[run.index] };
}

/** A saved list, or an empty one when the text is missing or not one. */
export function load(text) {
  try {
    const list = JSON.parse(text ?? "[]");
    return Array.isArray(list) ? [...new Set(list.filter((id) => typeof id === "string" && id))].slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
