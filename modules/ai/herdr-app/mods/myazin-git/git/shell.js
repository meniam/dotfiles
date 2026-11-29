// Herdr starts from Finder with PATH=/usr/bin:/bin:/usr/sbin:/sbin, so exec finds
// Apple's git, no gh, and commit hooks miss node or pnpm. The login shell knows the
// person's PATH: it is asked once, then local commands run through `env PATH=...`,
// which hooks inherit. A remote machine (`on`) runs through herdr-core with its own.
import { exec } from "herdr";

const MARK = "__MYAZIN_GIT_PATH__";
// Hooks and pushes may take a while; Herdr's default is 30 s.
export const WRITE_TIMEOUT = 600000;

let loginPath;

// The login shell's PATH, or null when it can't be read (then exec's own is used).
export function shellPath() {
  loginPath ??= exec("/bin/zsh", ["-lic", `printf '%s%s\\n' ${MARK} "$PATH"`], { timeout: 15000 })
    .then((r) => {
      const line = r.stdout.split("\n").find((l) => l.startsWith(MARK));
      return line ? line.slice(MARK.length).trim() || null : null;
    })
    .catch(() => null);
  return loginPath;
}

export async function run(command, args, { cwd, on, timeout } = {}) {
  if (on) return exec(command, args, { cwd, on, timeout });
  const path = await shellPath();
  if (!path) return exec(command, args, { cwd, timeout });
  return exec("/usr/bin/env", [`PATH=${path}`, command, ...args], { cwd, timeout });
}
