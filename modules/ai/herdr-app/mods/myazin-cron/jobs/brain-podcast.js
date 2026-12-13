// Every day: `just sync-all` in brain-podcast, the latest episodes of every podcast in its
// config/podcasts.yml: metadata, audio, and a transcript through OpenAI (paid). Files already there are
// skipped, so a run pays only for new episodes, and one cut off goes on where it stopped next time.

const REPO = "~/Projects/brain/brain-podcast";
const COMMAND = ["just", "sync-all"];
const TIMEOUT = 30 * 60_000; // a longer run is stopped; the next one picks it up
const TAIL = 15; // lines of its output in the notification

export default {
  about: "Daily just sync-all in brain-podcast, with transcripts through OpenAI: paid, for new episodes only.",

  schedule: { daily: "16:00" },

  // One item a day: the date is the key, so a day is synced once.
  async poll() {
    const d = new Date(), pad = (n) => String(n).padStart(2, "0");
    return [{ key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }];
  },

  async handle(item, ctx) {
    const [cmd, ...args] = COMMAND;
    const r = await ctx.exec(cmd, args, { cwd: REPO.replace(/^~/, ctx.home), timeout: TIMEOUT });
    const tail = `${r.stdout}${r.stderr}`.trim().split("\n").slice(-TAIL).join("\n");
    // A throw marks the day's row failed and notifies; Run now in the panel tries it again.
    if (r.code !== 0) throw new Error(`just sync-all exited with ${r.code}\n${tail}`);
    ctx.notify({ title: `brain-podcast synced (${item.key})`, body: tail, level: "success" });
  },
};
