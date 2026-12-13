import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

// Load the mod's methods with a small stand-in for Herdr's native list and scheduler.
export function load(file, names, bindings) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8")
    .replace(/^import [^;]*;/gm, "").replace(/^export /gm, "");
  return runInNewContext(source + "\n({" + names + "})", bindings);
}
