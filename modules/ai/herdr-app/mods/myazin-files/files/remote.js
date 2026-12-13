// Saving a file on another machine (a space's `machine`, reached through herdr-core).
// Herdr's writeTextFile writes only here, so a save there takes four steps, every value
// passed as an argument and never spliced into a script, and the text never in any
// process's arguments, where other users of a shared host could read it:
//   1. stage:   the text goes into a private file here (a 0700 folder under Herdr's data);
//   2. prepare: on the machine, follow a link to its file and make a private temp file
//               beside it (mktemp, 0600);
//   3. upload:  `hc file write --on <machine> <temp> < <staged file>`, run here, carries
//               the bytes over herdr-core's own connection, through stdin;
//   4. commit:  on the machine, only if the file still hashes to what the editor loaded and
//               the temp file to what was sent, give it the file's mode and rename it over
//               the file. Any failure to read or set the mode stops the save.
// A file changed by someone else since it was loaded fails the commit as a conflict with
// its current hash, which a deliberate "save mine over it" passes back as the expected one.
// A short lock serializes Files saves. Other programs can still write between the final
// comparison and rename. Cleanup after a lost connection is best effort.
import { createHash, randomBytes } from "crypto";

export const MAX_REMOTE_CHARS = 1000000;
const TIMEOUT = 20000;

export const CONFLICT = 3;
export const TORN = 4;
export const NO_TEMP = 5;
export const MISSING = 6;
export const BAD_LINK = 7;
export const NO_HASH = 8;
export const BAD_TEMP = 9;
export const NO_MODE = 10;
export const BUSY = 11;

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

// A machine name hc takes as one value, never as an option.
export const goodMachine = (on) => typeof on === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.@:+-]{0,127}$/.test(on);

// The SHA-256 of a file's bytes, from whichever tool the machine has.
const HASH_FN = `hash() {
  if command -v sha256sum >/dev/null 2>&1; then set -- "$(sha256sum < "$1")"
  elif command -v shasum >/dev/null 2>&1; then set -- "$(shasum -a 256 < "$1")"
  elif command -v openssl >/dev/null 2>&1; then set -- "$(openssl dgst -sha256 < "$1" | sed 's/^.*= *//')"
  else return ${NO_HASH}; fi
  set -- "\${1%% *}"
  [ \${#1} -eq 64 ] || return ${NO_HASH}
  printf '%s' "$1"
}`;

// A temp file this module made: absolute, hidden, ending in .myazin- and six characters,
// a regular file and not a link.
const TEMP_CHECK = `case $1 in /*/.*.myazin-??????) ;; *) exit ${BAD_TEMP} ;; esac
[ -f "$1" ] && [ ! -L "$1" ] || exit ${BAD_TEMP}`;

// $1 the file (absolute). Prints the real file and the temp file, NUL-separated.
export const PREPARE = `t=$1
case $t in /*) ;; *) exit ${MISSING} ;; esac
if [ -L "$t" ]; then r=$(readlink -f -- "$t" 2>/dev/null) || exit ${BAD_LINK}; case $r in /*) t=$r ;; *) exit ${BAD_LINK} ;; esac; fi
[ -f "$t" ] && [ ! -L "$t" ] || exit ${MISSING}
d=\${t%/*}; [ -n "$d" ] || d=/
umask 077
tmp=$(mktemp "$d/.\${t##*/}.myazin-XXXXXX") || exit ${NO_TEMP}
printf '%s\\0%s' "$t" "$tmp"`;

// Run here: $1 the machine, $2 the temp file there, $3 the staged file here.
export const UPLOAD = `exec hc file write --on "$1" "$2" < "$3"`;

// $1 the temp file. Removes it after a failed save.
export const DISCARD = `${TEMP_CHECK}
rm -f -- "$1"`;

// $1 the file. Prints its hash.
export const HASH = `${HASH_FN}
[ -f "$1" ] || exit ${MISSING}
hash "$1"`;

// $1 the temp file, $2 the file, $3 the hash the file must still have, $4 the temp file's.
export const COMMIT = `${HASH_FN}
${TEMP_CHECK}
tmp=$1 t=$2
give_up() { rm -f -- "$tmp"; exit "$1"; }
[ -f "$t" ] && [ ! -L "$t" ] || give_up ${MISSING}
sent=$(hash "$tmp") || give_up ${NO_HASH}
[ "$sent" = "$4" ] || give_up ${TORN}
lock="$t.myazin-save.lock"
umask 077
mkdir "$lock" 2>/dev/null || give_up ${BUSY}
trap 'rmdir "$lock" 2>/dev/null || :' EXIT
[ -f "$t" ] && [ ! -L "$t" ] && [ -w "$t" ] || give_up ${NO_MODE}
mode=$(stat -c %a -- "$t" 2>/dev/null || stat -f %Lp -- "$t" 2>/dev/null) || give_up ${NO_MODE}
case $mode in [0-7][0-7][0-7]|[0-7][0-7][0-7][0-7]) ;; *) give_up ${NO_MODE} ;; esac
current=$(hash "$t") || give_up ${NO_HASH}
if [ "$current" != "$3" ]; then rm -f -- "$tmp"; printf '%s' "$current"; exit ${CONFLICT}; fi
chmod "$mode" "$tmp" || give_up ${NO_MODE}
mv -f -- "$tmp" "$t" || give_up 1
printf '%s' "$sent"`;

// Run here: $1 the staging folder. Made private, and refused if it's a link.
const STAGE_DIR = `umask 077
mkdir -p -- "$1" && [ -d "$1" ] && [ ! -L "$1" ] && chmod 700 "$1"`;

export class RemoteConflict extends Error {
  constructor(hash) {
    super("The file changed on the other machine since it was loaded.");
    this.hash = hash;
  }
}

const MESSAGES = {
  [BUSY]: "Another save holds the file lock. Try again.",
  [MISSING]: "The file is gone from the other machine.",
  [NO_TEMP]: "Couldn't make a temporary file beside it on the other machine.",
  [BAD_LINK]: "The link couldn't be followed on the other machine.",
  [NO_HASH]: "The other machine has no sha256sum, shasum or openssl to check the file with.",
  [TORN]: "The text didn't arrive whole on the other machine. Nothing was changed.",
  [BAD_TEMP]: "The temporary file on the other machine isn't the one made for this save.",
  [NO_MODE]: "Couldn't keep the file's permissions on the other machine. Nothing was changed.",
};
const failure = (result) =>
  new Error(MESSAGES[result?.code] ?? `The other machine refused the save${result?.stderr ? `: ${result.stderr.trim().slice(0, 200)}` : "."}`);

export async function remoteHash(exec, on, path) {
  const result = await exec("sh", ["-c", HASH, "myazin-hash", path], { on, timeout: TIMEOUT });
  if (result.code !== 0) throw failure(result);
  const hash = result.stdout.trim();
  if (!/^[0-9a-f]{64}$/.test(hash)) throw failure(null);
  return hash;
}

// Writes `text` over `path` on `on` if the file still has the hash `expected`. Resolves with
// the new hash; rejects with RemoteConflict when the file changed, or an Error.
// io: { exec, writeFile, unlink, stageDir } — Herdr's exec, fs/promises, a folder here.
export async function remoteWrite(io, { on, path, text, expected }) {
  const { exec, writeFile, unlink, stageDir } = io;
  if (!goodMachine(on)) throw new Error("Not a file on another machine.");
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("\0")) throw new Error("Not a path on the other machine.");
  if (typeof text !== "string" || text.length > MAX_REMOTE_CHARS || text.includes("\0")) throw new Error("This text can't be saved on the other machine.");
  if (!/^[0-9a-f]{64}$/.test(expected ?? "")) throw new Error("The loaded version's hash is missing.");
  const there = (script, name, args) => exec("sh", ["-c", script, name, ...args], { on, timeout: TIMEOUT });
  const here = (script, name, args) => exec("sh", ["-c", script, name, ...args], { timeout: TIMEOUT });

  const made = await here(STAGE_DIR, "myazin-stage", [stageDir]);
  if (made.code !== 0) throw new Error("Couldn't make a private folder for the save here.");
  const staged = `${stageDir}/${randomBytes(12).toString("hex")}.txt`;
  try {
    await writeFile(staged, text);
    const prepared = await there(PREPARE, "myazin-prepare", [path]);
    if (prepared.code !== 0) throw failure(prepared);
    const [target, temp] = prepared.stdout.split("\0");
    if (!target?.startsWith("/") || !temp?.startsWith("/")) throw failure(null);
    let settled = false;
    try {
      const sent = await here(UPLOAD, "myazin-upload", [on, temp, staged]);
      if (sent.code !== 0) throw new Error(`Couldn't send the text to the other machine${sent.stderr ? `: ${sent.stderr.trim().slice(0, 200)}` : "."}`);
      const hash = sha256(text);
      const result = await there(COMMIT, "myazin-commit", [temp, target, expected, hash]);
      // A transport failure can also have a nonzero exit code. Retry cleanup then.
      settled = result.code === 0 || result.code === CONFLICT;
      if (result.code === CONFLICT) throw new RemoteConflict(result.stdout.trim());
      if (result.code !== 0) throw failure(result);
      return hash;
    } finally {
      if (!settled) await there(DISCARD, "myazin-discard", [temp]).catch(() => null);
    }
  } finally {
    await unlink(staged).catch(() => {});
  }
}
