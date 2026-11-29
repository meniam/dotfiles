// Pi extension for myazin-panels: tells the header which session file this Pi works in, as the
// label myazin.pi.session on its Herdr terminal, at start and after /new, /resume, /fork.
// Without it the header guesses the newest session in the pane's folder.
// Install: ln -s ~/.config/herdr-app/mods/myazin-panels/integrations/pi.ts ~/.pi/agent/extensions/myazin-panels.ts
// @ts-nocheck
import { execFile } from "node:child_process";

export default function (pi) {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) return;
  pi.on("session_start", (_event, ctx) => {
    if (ctx?.mode !== "tui") return;
    const file = ctx?.sessionManager?.getSessionFile?.();
    if (file) execFile("hc", ["label", terminal, `myazin.pi.session=${file}`], () => {});
  });
}
