// Local projects only. Inspect file names and Docker labels, never run project
// configuration on discovery. Only an explicit user action can start or stop a stack.
import { readdir } from "fs/promises";
import { exec, home, notify, window } from "herdr";
import { h_flex } from "gpui-base";
import { Icon } from "./ui.js";
import { partsOf } from "../git/checkouts.js";
import { displayNames } from "../privacy.js";

const COMPOSE = ["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"];
const FORMAT = '[{{json (.Label "com.docker.compose.project.working_dir")}},{{json (.Label "com.docker.compose.project")}},{{json (.Label "com.docker.compose.project.config_files")}},{{json .State}},{{json .Status}}]';
const PS = ["ps", "--all", "--filter", "label=com.docker.compose.project", "--format", FORMAT];
const INTERVAL = 30000;

async function cli(program, args, cwd, timeout = 10000) {
  // Finder's PATH may lack Homebrew and Docker Desktop. Pass user data as argv.
  const result = await exec("/bin/sh", ["-c", 'PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:$HOME/.local/bin"; export PATH; exec "$@"', "sidebar", program, ...args], { cwd, timeout });
  if (result.code !== 0) throw Error(result.stderr?.trim().split("\n").pop()?.slice(0, 200) || `${program} failed`);
  return result.stdout;
}

async function files(dir) {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

export async function discoverStacks(root) {
  const entries = await files(root);
  const stacks = [];
  if (entries.includes(".ddev") && (await files(root + "/.ddev")).includes("config.yaml"))
    stacks.push({ kind: "ddev", cwd: root, label: "DDEV" });
  for (const dir of ["", ".devcontainer", "docker", "deploy", "infra"]) {
    if (dir && !entries.includes(dir)) continue;
    const cwd = dir ? root + "/" + dir : root;
    const names = dir ? await files(cwd) : entries;
    const file = COMPOSE.find((f) => names.includes(f));
    if (file) stacks.push({ kind: "compose", cwd, file, label: dir ? "Compose · " + dir : "Compose" });
  }
  return stacks;
}

export function composeStatus(stack, rows) {
  const matches = rows.filter(([cwd, , config]) =>
    cwd === stack.cwd && (!config || config.split(",")[0] === cwd + "/" + stack.file));
  if (!matches.length) return { state: "new" };
  const projects = new Set(matches.map((r) => r[1]));
  const project = matches[0][1];
  if (projects.size !== 1 || !project || rows.some(([dir, p]) => p === project && dir !== stack.cwd))
    return { state: "unknown", error: "Ambiguous Compose project" };
  const live = matches.some(([, , , state]) => ["running", "restarting", "paused"].includes(state));
  const healthy = matches.every(([, , , state, status]) =>
    state === "running" ? !/unhealthy|starting/i.test(status) : /^Exited \(0\)/.test(status));
  return { project, state: !live ? "stopped" : healthy ? "running" : "partial" };
}

export function ddevStatus(raw) {
  const data = JSON.parse(raw).raw;
  if (!data?.status) throw Error("No DDEV project status");
  if (["stopped", "paused", "not found"].includes(data.status)) return { state: "stopped" };
  if (data.status !== "running") return { state: "partial" };
  const admin = data.services?.adminer;
  const secure = data.primary_url?.startsWith("https:");
  const links = {
    "Open site": data.primary_url,
    "Open Mailpit": (secure && data.mailpit_https_url) || data.mailpit_url,
    "Open Adminer": admin?.status === "running" && ((secure && admin.https_url) || admin.http_url),
  };
  return { state: "running", links: Object.entries(links).filter(([, url]) => /^https?:\/\/[^\s]+$/i.test(url)) };
}

export function stackCommand(stack, action) {
  if (action !== "start" && action !== "stop") throw Error("Invalid stack action");
  if (stack.kind === "ddev") return ["ddev", [action]];
  const args = ["compose"];
  if (stack.project) args.push("-p", stack.project);
  if (action === "start" && stack.state === "new") args.push("up", "-d");
  else args.push(action);
  return ["docker", args];
}

const isLive = (s) => s.state === "running" || s.state === "partial";
const preferred = (s) => s.state === "unknown" ? "refresh" : isLive(s) ? "stop" : "start";
const verbs = { refresh: "Refresh", start: "Start", stop: "Stop" };
const stackKey = (s) => s.kind + ":" + s.cwd;

export class ContainerControls {
  constructor() {
    this.byRoot = new Map();
    this.roots = new Map();
    this.busy = new Set();
    this.next = 0;
  }

  update(view, cx, changed) {
    if (!view.settings.containers) return;
    if (changed) {
      const roots = new Map();
      const userHome = home();
      for (const [id, key] of view.at) {
        const [machine, cwd] = partsOf(key);
        if (machine || !cwd || !(key in view.git)) continue;
        const root = view.git[key]?.root || cwd;
        if (root !== userHome && root !== "/") roots.set(id, root);
      }
      const previous = new Set(this.roots.values());
      this.roots = roots;
      for (const root of roots.values()) if (!previous.has(root)) this.next = 0;
    }
    const win = window();
    if (this.reading || Date.now() < this.next || !win?.active || win.visible === false) return;
    this.next = Date.now() + INTERVAL;
    const roots = [...new Set(this.roots.values())];
    if (!roots.length) {
      this.byRoot.clear();
      return;
    }
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const next = new Map();
        for (const root of roots) next.set(root, await discoverStacks(root));
        let docker;
        for (const stacks of next.values()) {
          for (const stack of stacks) {
            try {
              if (stack.kind === "ddev") {
                Object.assign(stack, ddevStatus(await cli("ddev", ["describe", "-j"], stack.cwd)));
              } else {
                // All spaces share one snapshot, including stopped containers.
                docker ??= cli("docker", PS).then((out) => out.split("\n").filter(Boolean).map(JSON.parse));
                Object.assign(stack, composeStatus(stack, await docker));
              }
            } catch (error) {
              stack.state = "unknown";
              stack.error = String(error.message ?? error);
            }
          }
        }
        if (JSON.stringify([...next]) !== JSON.stringify([...this.byRoot])) {
          this.byRoot = next;
          cx.notify();
        }
      } finally {
        this.reading = false;
      }
    });
  }

  stacks(id) {
    return this.byRoot.get(this.roots.get(id)) ?? [];
  }

  // The popup sends an opaque token back to the long-lived list. Never execute
  // a command or a working directory supplied by a popup or persisted state.
  menu(id) {
    this.actions = new Map();
    const rows = [];
    const add = (label, stack, action, url) => {
      const token = Date.now().toString(36) + "-" + rows.length;
      this.actions.set(token, { id, stack, action, url });
      rows.push({ token, label });
    };
    for (const s of this.stacks(id)) {
      if (this.busy.has(stackKey(s))) continue;
      for (const action of s.state === "partial" ? ["start", "stop"] : [preferred(s)])
        add(verbs[action] + " " + s.label, s, action);
      for (const [label, url] of s.links ?? []) add(label, s, "open", url);
    }
    if (rows.length) add("Refresh status");
    return rows;
  }

  choose(token, cx) {
    const item = this.actions?.get(token);
    if (!item) return;
    this.actions.clear();
    const { id, stack, action, url } = item;
    if (!stack) { this.next = 0; return; }
    const current = this.stacks(id).find((s) => stackKey(s) === stackKey(stack));
    if (!current || JSON.stringify(current) !== JSON.stringify(stack)) {
      notify({ title: "Container status changed. Reopen the menu.", level: "info" });
      return;
    }
    if (action === "open") return cx.open_url(url);
    this.act(current, action, cx);
  }

  act(stack, action, cx) {
    if (action === "refresh") {
      this.next = 0;
      notify({ title: "Checking " + stack.label, body: displayNames().hidden ? "" : stack.error, level: "info" });
      return;
    }
    const key = stackKey(stack);
    if (this.busy.has(key)) return;
    this.busy.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // Without its own file Compose may silently use a parent directory.
        const names = await files(stack.kind === "ddev" ? stack.cwd + "/.ddev" : stack.cwd);
        const config = stack.kind === "ddev" ? names.includes("config.yaml") : COMPOSE.find((f) => names.includes(f)) === stack.file;
        if (!config) throw Error("The project configuration changed. Refresh and retry.");
        const [program, args] = stackCommand(stack, action);
        if (stack.kind === "compose" && stack.state === "new") {
          // A project with the same default name might belong to another checkout.
          const ids = await cli("docker", ["compose", "ps", "--all", "-q"], stack.cwd);
          if (ids.trim()) throw Error("Existing containers found. Check the project name and refresh.");
        }
        await cli(program, args, stack.cwd, 600000);
        notify({ title: stack.label + (action === "start" ? " started" : " stopped"), level: "success" });
      } catch (error) {
        notify({ title: verbs[action] + " " + stack.label + " failed", body: displayNames().hidden ? "" : String(error.message ?? error), level: "error" });
      } finally {
        this.busy.delete(key);
        this.next = 0;
        cx.notify();
      }
    });
  }

  button(id, stack, t) {
    const busy = this.busy.has(stackKey(stack));
    const action = preferred(stack);
    const color = { running: t.done, partial: t.ansi3, unknown: t.blocked }[stack.state] ?? t.dim;
    const stop = (_e, cx) => cx.stop_propagation();
    return h_flex().id(`stack-${id}-${stack.kind}-${stack.label}`).size(18).flex_none()
      .items_center().justify_center().rounded(4).text_color(color)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .accessibility_label(verbs[action] + " " + stack.label)
      .tooltip(busy ? stack.label + "…" : `${verbs[action]} ${stack.label} · ${stack.state}`)
      .on_mouse_down("left", stop).on_mouse_up("left", stop)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!busy) this.act(stack, action, cx);
      })
      .child(busy ? Icon("spinner", 13).spin(900) : Icon(stack.kind, 15));
  }
}
