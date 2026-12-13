// One bounded transfer per version, through Herdr's existing machine connection.
// The base64 output (including line breaks) must fit the host's 8 MiB stdout limit.
import { Buffer } from "buffer";
import { createHash } from "crypto";
import { goodMachine } from "./remote.js";
import { rasterSize } from "./picture.js";

const LIMIT = 5 * 1024 * 1024;
const STAT = `[ -f "$1" ] && (stat -Lc '%s %y %i' -- "$1" 2>/dev/null || stat -Lf '%z %m %i' "$1")`;
const FETCH = `[ -f "$1" ] || exit 1
head -c ${LIMIT + 1} < "$1" | base64`;
const CREATE = `umask 077
mkdir -p "$1" && [ ! -L "$1" ] && (set -C; : > "$2")`;

export async function remoteMedia(io, file, owner, cache, previous) {
  const { path, on } = file;
  const ext = path.split(".").pop().toLowerCase();
  if (!goodMachine(on) || !path.startsWith("/") || !/^v[a-z0-9]+$/i.test(owner) || !/^(?:png|jpe?g|gif|webp|bmp|pdf)$/.test(ext)) {
    throw Error("Invalid remote preview.");
  }
  const run = (script) => io.exec("sh", ["-c", script, "media", path], { on, timeout: 20000 });
  const stat = await run(STAT);
  const stamp = stat.stdout.trim();
  const length = Number(stamp.split(" ")[0]);
  if (stat.code || !Number.isSafeInteger(length) || length < 1) throw Error("Can't read the remote file.");
  if (length > LIMIT) throw Error("Remote images and PDFs can be up to 5 MiB.");
  if (previous?.file === file && previous.stamp === stamp) return previous;
  const result = await run(FETCH);
  if (result.code) throw Error("Couldn't transfer the remote file. Check head and base64 on the machine.");
  const bytes = Buffer.from(result.stdout, "base64");
  if (bytes.length !== length) throw Error("Incomplete remote preview.");
  const size = rasterSize(bytes);
  if (ext === "pdf" ? String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-" : !size || size.width * size.height > 40000000) {
    throw Error("Invalid or oversized remote preview.");
  }
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const name = `${owner}-${digest}-${length}.${ext}`;
  if (previous?.name !== name) {
    const target = cache + "/" + name;
    const made = await io.exec("sh", ["-c", CREATE, "preview", cache, target], { timeout: 5000 });
    if (made.code) throw Error("Couldn't create a private preview copy.");
    try {
      await io.writeFile(target, bytes);
    } catch (e) {
      await io.unlink(target).catch(() => {});
      throw e;
    }
  }
  return { file, stamp, size, name };
}
