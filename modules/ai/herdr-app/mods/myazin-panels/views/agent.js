// The coding agent in a terminal, read from the agent's own files, and what the header does
// with it: fork, side chat, a brief back to the main conversation.
//   Claude Code  <claude_dir>/sessions/<pid>.json: id, name, folder;
//                projects/<slug>/<id>.jsonl the log; <id>/subagents its sub-agents
//   Qwen Code    <qwen_dir>/sessions/<pid>.json; projects/<slug>/chats/<id>.jsonl the log,
//                <id>.title.json its name
//   Codex        the rollout <codex_dir>/sessions/Y/M/D/rollout-…-<id>.jsonl its process holds
//                open; the name in session_index.jsonl; sub-agents are rollouts whose first
//                line names it parent_thread_id
//   Pi           the label myazin.pi.session that integrations/pi.ts sets on the terminal, or
//                else the newest <pi_dir>/sessions/--<folder>--/*.jsonl written since Pi started
// Context windows come from the agent (Codex), Pi's models-store.json or Qwen's copy of
// models.dev; the setting context_window covers a model none of them knows.
// Labels on a copy's terminal say where it came from: herdr.fork.of / herdr.sidechat.of
// (the source terminal) and herdr.copy.of.name (its conversation's name).
import { exec, hc, home, readTextFile, terminals, spaces, notify } from "herdr";

export const parse = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};
const read = (path) => readTextFile(path).catch(() => null);
const sh = async (script, args = []) => (await exec("sh", ["-c", script, "sh", ...args.map(String)], { timeout: 10000 }).catch(() => null))?.stdout ?? "";
export const expand = (path) => (path === "~" ? home() : path.startsWith("~/") ? `${home()}${path.slice(1)}` : path);
// Claude and Qwen name a project folder after the folder it started in, every other character a "-".
const slug = (cwd) => String(cwd).replace(/[^A-Za-z0-9-]/g, "-");
// Pi: "/Users/me/x" is "--Users-me-x--".
const piSlug = (cwd) => `--${String(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
const textOf = (content, type = "text") =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((c) => c?.type === type).map((c) => c.text).join("\n\n") : "";

const KINDS = { claude: ["claude", "claude.exe"], codex: ["codex"], pi: ["pi"], qwen: ["qwen"] };
export const AGENT_NAMES = { claude: "Claude Code", codex: "Codex", pi: "Pi", qwen: "Qwen Code" };

// Which agent runs in the foreground: by the process name or argv[0] (Pi and Qwen run as node).
export function kindOf(fg) {
  const names = [fg?.name, String(fg?.argv?.[0] ?? "").split("/").pop()];
  return Object.keys(KINDS).find((k) => names.some((n) => KINDS[k].includes(n))) ?? null;
}

export const labelsOf = (terminal) => terminals().find((x) => x.address === terminal)?.labels ?? {};

// A log appears with the first message; until then null, asked again next time.
const logs = new Map();
async function findLog(root, dir, file) {
  const key = `${root}/${file}`;
  if (logs.has(key)) return logs.get(key);
  const out = await sh('[ -f "$1/$2/$3" ] && { echo "$1/$2/$3"; exit; }; for f in "$1"/*/"$3"; do [ -f "$f" ] && { echo "$f"; exit; }; done', [root, dir, file]);
  const path = out.trim() || null;
  if (path) logs.set(key, path);
  return path;
}

// "[[dd-]hh:]mm:ss" from ps, in milliseconds.
function elapsed(etime) {
  const [days, rest] = etime.includes("-") ? etime.split("-") : ["0", etime];
  return rest.split(":").reduce((s, x) => s * 60 + Number(x), 0) * 1000 + Number(days) * 86400000;
}

// Per agent: (foreground, its folder, terminal) → { id, cwd, name, log } or null.
const FIND = {
  async claude(fg, dir) {
    const s = parse(await read(`${dir}/sessions/${fg.pid}.json`));
    if (!s?.sessionId) return null;
    const cwd = s.cwd ?? fg.cwd;
    return { id: s.sessionId, cwd, name: s.name ?? null, log: await findLog(`${dir}/projects`, slug(cwd), `${s.sessionId}.jsonl`) };
  },

  async qwen(fg, dir) {
    const s = parse(await read(`${dir}/sessions/${fg.pid}.json`));
    if (!s?.sessionId) return null;
    const cwd = s.cwd ?? fg.cwd;
    const log = await findLog(`${dir}/projects`, slug(cwd), `chats/${s.sessionId}.jsonl`);
    const title = log ? parse(await read(log.replace(/\.jsonl$/, ".title.json")))?.displayName : null;
    return { id: s.sessionId, cwd, name: title || s.name || null, log };
  },

  // The main rollout among those the process (or its child) holds open; sub-agents' are skipped.
  async codex(fg, dir) {
    const out = await sh(
      `for p in "$1" $(pgrep -P "$1"); do lsof -p "$p" -Fn 2>/dev/null; done | sed -n 's/^n//p' | grep '/rollout-.*\\.jsonl$' | sort -u |
       while read -r f; do case "$f" in "$2"/sessions/*) head -n 1 "$f" | grep -qF '"thread_source":"subagent"' || { echo "$f"; exit; };; esac; done`,
      [fg.pid, dir],
    );
    const log = out.trim();
    const id = log.match(/-([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/)?.[1];
    if (!id) return null;
    const [cwd, index] = (await sh('head -n 1 "$1" | grep -o \'"cwd":"[^"]*"\' | head -n 1; grep -F "\\"id\\":\\"$2\\"" "$3/session_index.jsonl" 2>/dev/null | tail -n 1', [log, id, dir])).split("\n");
    return { id, cwd: parse(`{${cwd}}`)?.cwd ?? fg.cwd, name: parse(index)?.thread_name ?? null, log };
  },

  async pi(fg, dir, t) {
    let log = t?.labels?.["myazin.pi.session"] ?? null;
    if (!log) {
      const [etime, newest] = (await sh('ps -o etime= -p "$1" | tr -d " "; f=$(ls -t "$2"/*.jsonl 2>/dev/null | head -n 1); [ -n "$f" ] && echo "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f") $f"', [fg.pid, `${dir}/sessions/${piSlug(fg.cwd)}`])).split("\n");
      const at = Number(newest?.split(" ")[0]) * 1000;
      if (etime && at >= Date.now() - elapsed(etime) - 5000) log = newest.slice(newest.indexOf(" ") + 1);
    }
    const id = log?.match(/_([0-9a-f-]{36})\.jsonl$/)?.[1];
    if (!id) return null;
    // The file appears with the first reply; the label names it from the start.
    const [written, info] = (await sh('[ -f "$1" ] && echo y || echo n; grep -F \'"type":"session_info"\' "$1" 2>/dev/null | tail -n 1', [log])).split("\n");
    return { id, cwd: fg.cwd, name: parse(info)?.name ?? null, log: written === "y" ? log : null };
  },
};

// { kind, terminal, pid, argv, cwd, id, name, log } for the agent in the foreground, or null.
export async function sessionOf(terminal, a) {
  const t = terminals().find((x) => x.address === terminal);
  const fg = t?.foreground;
  const kind = kindOf(fg);
  if (!fg?.pid || !kind || a[kind] === false) return null;
  const found = await FIND[kind](fg, expand(a[`${kind}_dir`] ?? `~/.${kind}`), t);
  return found && { kind, terminal, pid: fg.pid, argv: fg.argv ?? [], ...found, cwd: found.cwd ?? fg.cwd };
}

// Model id → context window, from Pi's models-store.json and Qwen's models.dev copy.
let windows = null;
async function windowOf(a, model, provider) {
  if (!model) return null;
  if (!windows || Date.now() - windows.at > 600000) {
    windows = { at: Date.now(), pi: parse(await read(`${expand(a.pi_dir)}/models-store.json`)) ?? {}, dev: parse(await read(`${expand(a.qwen_dir)}/model-registry.json`))?.models ?? {} };
  }
  const id = String(model).replace(/\[[^\]]*\]$/, "");
  const fromPi = (p) => windows.pi[p]?.models?.find((m) => m.id === id)?.contextWindow;
  return (provider && fromPi(provider)) || windows.dev[id]?.context || Object.keys(windows.pi).map(fromPi).find(Boolean) || null;
}

const lastLine = async (log, ...needles) =>
  parse((await sh(`tail -c 262144 "$1" | grep -F "$2" ${needles.length > 1 ? '| grep -F "$3"' : ""} | grep -vF '"isSidechain":true' | tail -n 1`, [log, ...needles])).trim());

// Tokens in the context now: the last main-thread turn's input, cached or not, and the window
// when known. Null when the log's tail has no turn (a long tool output can fill it); the
// header keeps the reading from before then.
export async function contextOf(s, a) {
  if (!s?.log) return null;
  if (s.kind === "codex") {
    const info = (await lastLine(s.log, '"type":"token_count"'))?.payload?.info;
    const u = info?.last_token_usage;
    return u ? { used: u.input_tokens ?? 0, window: info.model_context_window ?? null } : null;
  }
  if (s.kind === "qwen") {
    const d = await lastLine(s.log, '"usageMetadata"');
    const u = d?.usageMetadata ?? d?.message?.usageMetadata;
    return u ? { used: u.promptTokenCount ?? 0, window: await windowOf(a, d.model ?? d.executionContext?.modelId) } : null;
  }
  if (s.kind === "pi") {
    const m = (await lastLine(s.log, '"usage"', '"role":"assistant"'))?.message;
    const u = m?.usage;
    return u ? { used: (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), window: await windowOf(a, m.model, m.provider) } : null;
  }
  const m = (await lastLine(s.log, '"usage"'))?.message;
  const u = m?.usage;
  return u ? { used: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), window: await windowOf(a, m.model) } : null;
}

// Agents whose sub-agents the header lists.
export const hasSubagents = (s) => s?.kind === "claude" || s?.kind === "codex";
// What the sub-agent popup needs to find them: { kind, log, id, dir }.
export const subagentSource = (s, a) => ({ kind: s.kind, log: s.log, id: s.id, dir: expand(a.codex_dir) });

// Neither agent always marks a sub-agent finished: one not marked is running while its log
// moved in the last ten minutes.
const IDLE_MS = 10 * 60 * 1000;
const day = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll("-", "/");

export async function subagentsOf(src) {
  const now = Date.now(), list = [];
  if (src.kind === "codex") {
    // The last three days' rollouts whose first line names this conversation as the parent.
    // One awk process reads and closes each header. Separate lines preserve empty fields.
    const dirs = [0, 1, 2].map((n) => `${src.dir}/sessions/${day(now - n * 86400000)}`);
    const out = await sh(
      String.raw`id=$1; shift
      for d in "$@"; do for f in "$d"/rollout-*.jsonl; do
        [ -f "$f" ] || continue
        case "$f" in *[[:cntrl:]]*) continue;; esac
        printf '%s\n' "$f"
      done; done |
      LC_ALL=C awk -v id="$id" '
        function field(key, prefix) {
          prefix = "\"" key "\":\""
          if (match(h, prefix "[^\"]*\""))
            return substr(h, RSTART + length(prefix), RLENGTH - length(prefix) - 1)
          return ""
        }
        {
          f = $0
          ok = (getline h < f)
          close(f)
          if (ok > 0 && index(h, "\"parent_thread_id\":\"" id "\""))
            print f "\n" field("agent_nickname") "\n" field("agent_path")
        }' |
      while IFS= read -r f && IFS= read -r nick && IFS= read -r role; do
        last=$(tail -c 65536 "$f" | grep -o '"type":"task_[a-z]*"' | tail -n 1 | cut -d'"' -f4)
        printf '%s\t%s\t%s\t%s\t%s\n' "$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f")" "$f" "$nick" "$role" "$last"
      done | sort -rn | head -n 40`,
      [src.id, ...dirs],
    );
    for (const row of out.split("\n").filter(Boolean)) {
      const [mtime, jsonl, nick, role, last] = row.split("\t");
      if (!jsonl || !Number.isFinite(Number(mtime))) continue;
      const at = Number(mtime) * 1000;
      list.push({
        id: jsonl.match(/-([0-9a-f-]{36})\.jsonl$/)?.[1] ?? jsonl,
        jsonl,
        kind: "codex",
        type: role?.split("/").pop() || "agent",
        description: nick || "",
        running: last === "task_started" && now - at <= IDLE_MS,
        at,
      });
    }
  } else {
    const dir = `${src.log.replace(/\.jsonl$/, "")}/subagents`;
    const out = await sh('for f in "$1"/*.meta.json; do [ -f "$f" ] || continue; l=${f%.meta.json}.jsonl; printf "%s\\t%s\\n" "$(stat -c %Y "$l" 2>/dev/null || stat -f %m "$l" 2>/dev/null || echo 0)" "$l"; done | sort -rn | head -n 40', [dir]);
    for (const row of out.split("\n").filter(Boolean)) {
      const [mtime, jsonl] = row.split("\t");
      if (!jsonl) continue;
      const meta = parse(await read(jsonl.replace(/\.jsonl$/, ".meta.json")));
      if (!meta) continue;
      const at = Number(mtime) * 1000;
      list.push({
        id: jsonl.split("/").pop().replace(/^agent-|\.jsonl$/g, ""),
        jsonl,
        kind: "claude",
        type: meta.agentType ?? "agent",
        description: meta.description ?? "",
        running: meta.finished !== true && now - at <= IDLE_MS,
        at,
      });
    }
  }
  return list.sort((a, b) => Number(b.running) - Number(a.running) || b.at - a.at);
}

export function formatTokens(n) {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}m`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

export const ago = (ms) => (ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))}m` : ms < 86400000 ? `${Math.round(ms / 3600000)}h` : `${Math.round(ms / 86400000)}d`);

export function originOf(labels) {
  const name = (of) => labels["herdr.copy.of.name"] ?? of;
  if (labels["herdr.sidechat.of"]) return `side chat of ${name(labels["herdr.sidechat.of"])}`;
  if (labels["herdr.fork.of"]) return `fork of ${name(labels["herdr.fork.of"])}`;
  return null;
}

// Each agent's flags that matter for a copy: `value` take a value and stay, `drop` go,
// `dropValue` go with their value. Words that are not flags (a prompt, a subcommand, a
// session id) go too, so the copy doesn't repeat the main's first task.
const FLAGS = {
  claude: {
    value: ["--model", "--permission-mode", "--add-dir", "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--settings", "--setting-sources", "--mcp-config", "--append-system-prompt", "--system-prompt", "--append-system-prompt-file", "--system-prompt-file", "--agent", "--agents", "--fallback-model", "--plugin-dir", "--betas", "--effort", "--max-turns", "--permission-prompt-tool"],
    drop: ["--continue", "-c", "--fork-session", "-p", "--print"],
    dropValue: ["--resume", "-r", "--session-id", "--name", "-n", "--output-format", "--input-format"],
  },
  qwen: {
    value: ["--model", "-m", "--approval-mode", "--sandbox-image", "--include-directories", "--extensions", "-e", "--allowed-tools", "--allowed-mcp-server-names", "--system-prompt", "--append-system-prompt", "--advisor", "--workflow-mode", "--auth-type"],
    drop: ["--continue", "-c", "--fork-session"],
    dropValue: ["--resume", "-r", "--session-id", "--prompt", "-p", "--prompt-interactive", "-i", "--output-format", "--input-format"],
  },
  codex: {
    value: ["-c", "--config", "-m", "--model", "-p", "--profile", "-s", "--sandbox", "-a", "--ask-for-approval", "-C", "--cd", "-i", "--image", "--add-dir", "--enable", "--disable", "--local-provider"],
    drop: ["--last", "--all"],
    dropValue: [],
  },
  pi: {
    value: ["--provider", "--model", "--models", "--thinking", "--tools", "--api-key", "--extension", "-e", "--append-system-prompt", "--system-prompt", "--session-dir"],
    drop: ["--continue", "-c", "--resume", "-r", "--no-session", "--print", "-p"],
    dropValue: ["--session", "--session-id", "--fork", "--name", "-n", "--export", "--mode"],
  },
};

function ownFlags(kind, given) {
  const f = FLAGS[kind], out = [];
  for (let i = 0; i < given.length; i++) {
    const x = String(given[i]);
    if (!x.startsWith("-")) continue;
    const name = x.split("=")[0];
    const next = !x.includes("=") && i + 1 < given.length && !String(given[i + 1]).startsWith("-");
    if (f.drop.includes(name)) continue;
    if (f.dropValue.includes(name)) {
      if (next) i++;
      continue;
    }
    out.push(x);
    if (f.value.includes(name) && next) out.push(String(given[++i]));
  }
  return out;
}

// Claude Code through another provider (GLM on Z.ai and the like) is a shell function that
// sets ANTHROPIC_BASE_URL. Its copy runs through the same function: the launchers setting maps
// a piece of that URL to the command, "api.z.ai=glm". Only the URL is read, never a token.
async function launcherOf(pid, launchers) {
  if (!launchers?.length) return null;
  const url = (await sh("ps -wwE -o command= -p \"$1\" | tr ' ' '\\n' | grep '^ANTHROPIC_BASE_URL=' | head -n 1 | cut -d= -f2-", [pid])).trim();
  if (!url) return null;
  for (const entry of launchers) {
    const [part, ...command] = String(entry).split("=");
    if (part.trim() && url.includes(part.trim())) return command.join("=").trim() || null;
  }
  return null;
}

// The main's own flags, then this conversation forked. Through a login shell, so PATH and
// shell functions are as in any terminal.
async function copyArgv(s, a) {
  const flags = ownFlags(s.kind, s.argv.slice(1));
  const tail = s.kind === "codex" ? ["fork", ...flags, s.id] : s.kind === "pi" ? [...flags, "--fork", s.log] : [...flags, "--resume", s.id, "--fork-session"];
  const via = s.kind === "claude" ? await launcherOf(s.pid, a.launchers) : null;
  return via ? ["/bin/zsh", "-lic", `${via} "$@"`, "zsh", ...tail] : ["/bin/zsh", "-lic", 'exec "$@"', "zsh", s.argv[0] || s.kind, ...tail];
}

// kind "fork": a new tab in the pane's space; "side": a split to the right of the pane.
export async function copyConversation(kind, s, pane, a) {
  if (!s.log) {
    notify({ title: "Nothing to copy yet", body: "This conversation has no messages: send one first", level: "warning", timeout: 4000 });
    return;
  }
  const argv = JSON.stringify(await copyArgv(s, a));
  let args;
  if (kind === "side") args = ["do", "pane.split", "--pane", pane.pane, "--direction", "right", "--argv", argv];
  else {
    const space = spaces().find((sp) => sp.tabs.some((t) => t.id === pane.tab))?.id;
    const name = `${(s.name ?? AGENT_NAMES[s.kind]).slice(0, 24)} fork`;
    args = ["do", "tab.new", ...(space ? ["--space", space] : []), "--name", name, "--folder", s.cwd ?? pane.cwd, "--argv", argv];
  }
  const made = parse((await exec("herdr-app", args).catch(() => null))?.stdout);
  if (!made?.terminal) {
    notify({ title: kind === "side" ? "Side chat didn't start" : "Fork didn't start", level: "error" });
    return;
  }
  await hc(["label", made.terminal, `herdr.${kind === "side" ? "sidechat" : "fork"}.of=${s.terminal}`, `herdr.copy.of.name=${s.name ?? s.terminal}`]).catch(() => null);
}

// Typed into a side chat: it writes a brief and sends it to the main conversation itself.
export function askBrief(s, main) {
  const name = labelsOf(s.terminal)["herdr.copy.of.name"] ?? main;
  const prompt = [
    `Write a short brief for the main conversation (${name}), in this conversation's language: what we decided since the last brief, why, and the concrete next steps.`,
    "Then deliver it by running exactly this command, with the brief in place of <brief>:",
    `hc send ${main} "$(cat <<'BRIEF'`,
    "Brief from the side chat: <brief>",
    "BRIEF",
    ')"',
  ].join("\n");
  return hc(["send", s.terminal, prompt]).catch(() => notify({ title: "Couldn't ask for a brief", level: "error" }));
}

// A sub-agent's task and what it said, as plain paragraphs: { task, replies: [text] }.
// Codex encrypts a sub-agent's task: only its header ("Task name: …") is readable.
export async function transcriptOf(jsonl, kind) {
  const text = (await read(jsonl)) ?? "";
  let task = "";
  const replies = [];
  for (const line of text.split("\n")) {
    const d = parse(line);
    if (kind === "codex") {
      const p = d?.payload;
      if (d?.type !== "response_item") continue;
      if (!task && p?.type === "agent_message") task = textOf(p.content, "input_text").replace(/\nPayload:\s*$/, "").trim();
      else if (p?.type === "message" && p.role === "assistant") {
        const t = textOf(p.content, "output_text").trim();
        if (t) replies.push(t);
      }
      continue;
    }
    const m = d?.message;
    if (!m) continue;
    if (!task && d.type === "user" && m.role === "user") task = textOf(m.content);
    else if (m.role === "assistant") {
      const t = textOf(m.content).trim();
      if (t) replies.push(t);
    }
  }
  return { task, replies };
}
