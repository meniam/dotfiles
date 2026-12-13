// SVG for the preview: a copy that can't reach anything outside itself. Herdr's image
// loader runs no scripts, but an SVG can still name other files and web addresses (href,
// url(), @import, xml-stylesheet, xml:base), and an XML doctype can define entities that
// expand without end. So the copy keeps only the drawing: no doctype or entities, no
// scripts, foreignObject or animation, no event attributes, and only same-document
// references (`#id`) or inline raster data. CSS with escapes or imports, and xml:base, are
// refused: what this can't make safe is never passed on, and the preview never falls back
// to the file itself. The root's width and height are rewritten to a bounded pixel size,
// with a viewBox, so the loader never rasterizes a drawing that claims to be huge.
//
// The scan runs in steps (SvgSanitize.step) under a time budget per step and a work budget
// for the whole file.
import { Scanner, decodeEntities, readAttributes } from "./markup.js";

export const MAX_SVG_CHARS = 1024 * 1024;
// The longest side the preview rasterizes, and the most pixels.
export const MAX_SVG_SIDE = 4096;
export const MAX_SVG_PIXELS = 16_000_000;
export const WORK_FACTOR = 8;
const MAX_ELEMENTS = 200000;

// A static preview animates nothing, and `set`/`animate` could swap a reference in later.
const DROP_ELEMENTS = new Set(["script", "foreignobject", "iframe", "object", "embed", "audio", "video", "canvas", "handler", "listener",
  "animation", "set", "animate", "animatemotion", "animatetransform", "animatecolor", "discard", "link", "meta"]);
const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i;

// XML's own entities and numeric references, decoded so they're checked as what they mean;
// the copy writes them again escaped. A reference past U+10FFFF becomes U+FFFD.
const decode = (text) => decodeEntities(text, true);
const escapeText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A reference that stays inside the document: `#id`, or a raster picture written into it.
const safeReference = (value) => {
  const v = value.trim();
  return /^#[^\s'"()]*$/.test(v) || INLINE_IMAGE.test(v);
};

const URL_CALL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;

// CSS that only names the document's own parts: url(#id) or inline rasters. Escapes,
// imports, script-ish values or a url( that doesn't close make it null: refused.
function safeStyle(css) {
  if (css.length > 262144 || /\\|@import|@namespace|expression\s*\(|javascript:|behavior\s*:|-moz-binding|image-set\s*\(|src\s*\(/i.test(css)) return null;
  let refused = false;
  const out = css.replace(URL_CALL, (whole, _q, target) => {
    if (safeReference(target)) return whole;
    refused = true;
    return whole;
  });
  if (refused || /url\(/i.test(out.replace(URL_CALL, ""))) return null;
  return out;
}

const quoteValue = (value) => `"${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`;

const number = (value) => {
  const m = /^\s*([0-9]*\.?[0-9]+(?:e[+-]?\d+)?)\s*(px)?\s*$/i.exec(value ?? "");
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

// The drawing's size in pixels from the root's attributes: width and height in px, else
// from the viewBox, else 300 × 150 as browsers take it; scaled down to the preview's bounds.
export function rootSize(width, height, viewBox) {
  let w = number(width);
  let h = number(height);
  const box = String(viewBox ?? "").trim().split(/[\s,]+/).map(Number);
  const hasBox = box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0;
  if (hasBox) {
    if (w && !h) h = (w * box[3]) / box[2];
    else if (h && !w) w = (h * box[2]) / box[3];
    else if (!w && !h) [w, h] = [box[2], box[3]];
  }
  w ||= 300;
  h ||= 150;
  let scale = Math.min(1, MAX_SVG_SIDE / Math.max(w, h));
  if (w * h * scale * scale > MAX_SVG_PIXELS) scale = Math.sqrt(MAX_SVG_PIXELS / (w * h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    // The coordinates the drawing was made in, so the new size scales it rather than crops.
    viewBox: hasBox ? box.join(" ") : `0 0 ${number(width) ?? 300} ${number(height) ?? 150}`,
  };
}

export class SvgSanitize {
  constructor(text) {
    this.source = String(text ?? "");
    this.out = [];
    this.pos = 0;
    this.done = false;
    this.problem = null;
    this.size = null;
    this.dropping = null;
    this.depth = 0;
    this.inStyle = false;
    this.elements = 0;
    this.sawRoot = false;
    const s = this.source;
    if (s.length > MAX_SVG_CHARS) this.fail("This SVG is too large to preview.");
    else if (s.includes("\0")) this.fail("This SVG isn't text.");
    this.scan = new Scanner(s);
    this.budget = s.length * WORK_FACTOR + 100000;
  }

  fail(problem) {
    this.problem ??= problem;
    this.done = true;
    this.out = [];
  }

  // { svg, width, height } or { problem }, once `done`.
  result() {
    if (this.problem) return { problem: this.problem };
    if (!this.sawRoot) return { problem: "This file has no <svg> element." };
    return { svg: this.out.join(""), width: this.size.width, height: this.size.height };
  }

  step(ms = Infinity) {
    const until = Date.now() + ms;
    let n = 0;
    while (!this.done) {
      this.token();
      if (this.scan.work > this.budget) this.fail("This SVG is too complex to preview. Source shows it.");
      if ((++n & 31) === 0 && Date.now() >= until) break;
    }
    return this.done;
  }

  styleText(text) {
    const css = safeStyle(text);
    if (css === null) return this.fail("This SVG's styles use imports, escapes or outside files, so it isn't previewed. Source shows it.");
    this.out.push(escapeText(css));
  }

  token() {
    const s = this.source;
    if (this.pos >= s.length) {
      this.done = true;
      return;
    }
    const open = this.scan.find("<", this.pos);
    if (open < 0 || open > this.pos) {
      const end = open < 0 ? s.length : open;
      if (!this.dropping) {
        const chunk = s.slice(this.pos, end);
        if (this.inStyle) this.styleText(decode(chunk));
        else this.out.push(escapeText(decode(chunk)));
      }
      this.pos = end;
      return;
    }
    if (s.startsWith("<!--", open)) {
      const close = this.scan.find("-->", open + 4);
      this.pos = close < 0 ? s.length : close + 3;
      return;
    }
    if (s.startsWith("<![CDATA[", open)) {
      const close = this.scan.find("]]>", open + 9);
      const body = s.slice(open + 9, close < 0 ? s.length : close);
      this.pos = close < 0 ? s.length : close + 3;
      if (this.dropping) return;
      if (this.inStyle) this.styleText(body);
      else this.out.push(escapeText(body));
      return;
    }
    if (s.startsWith("<?", open)) {
      const close = this.scan.find("?>", open + 2);
      // <?xml-stylesheet?> would load an outside style sheet.
      if (/^<\?xml-stylesheet/i.test(s.slice(open, open + 20))) return this.fail("This SVG links an outside style sheet, so it isn't previewed. Source shows it.");
      this.pos = close < 0 ? s.length : close + 2;
      return;
    }
    if (s.startsWith("<!", open)) return this.fail("This SVG declares a doctype or entities, so it isn't previewed. Source shows it.");
    const tag = this.scan.tag(open);
    if (!tag) {
      if (!this.dropping) this.out.push("&lt;");
      this.pos = open + 1;
      return;
    }
    this.pos = tag.end;
    if (++this.elements > MAX_ELEMENTS) return this.fail("This SVG has too many elements to preview. Source shows it.");
    const local = tag.name.split(":").pop();
    if (this.dropping) {
      if (local === this.dropping) {
        if (tag.closing) this.depth--;
        else if (!tag.self) this.depth++;
        if (this.depth === 0) this.dropping = null;
      }
      return;
    }
    if (DROP_ELEMENTS.has(local)) {
      if (!tag.closing && !tag.self) {
        this.dropping = local;
        this.depth = 1;
      }
      return;
    }
    if (local === "style") this.inStyle = !tag.closing && !tag.self;
    const name = s.slice(open + (tag.closing ? 2 : 1), open + (tag.closing ? 2 : 1) + tag.name.length);
    if (tag.closing) {
      this.out.push(`</${name}>`);
      return;
    }
    const attrs = this.attributes(tag);
    if (attrs === null) return;
    if (local === "svg" && !this.sawRoot) {
      this.sawRoot = true;
      const get = (n) => attrs.find((a) => a.lower === n)?.value;
      this.size = rootSize(get("width"), get("height"), get("viewbox"));
      const kept = attrs.filter((a) => !["width", "height", "viewbox"].includes(a.lower));
      kept.push({ name: "width", value: String(this.size.width) }, { name: "height", value: String(this.size.height) }, { name: "viewBox", value: this.size.viewBox });
      this.out.push(`<${name}${kept.map((a) => (a.value === null ? ` ${a.name}` : ` ${a.name}=${quoteValue(a.value)}`)).join("")}${tag.self ? "/" : ""}>`);
      return;
    }
    if (!this.sawRoot) return this.fail("This SVG doesn't start with an <svg> element.");
    this.out.push(`<${name}${attrs.map((a) => (a.value === null ? ` ${a.name}` : ` ${a.name}=${quoteValue(a.value)}`)).join("")}${tag.self ? "/" : ""}>`);
  }

  // The attributes worth keeping, values decoded; null when the SVG is refused.
  attributes(tag) {
    const out = [];
    for (const a of readAttributes(this.source, tag.attrsStart, tag.attrsEnd, decode, 512)) {
      const { lower, value } = a;
      if (lower.startsWith("on")) continue;
      if (lower === "xml:base" || lower.endsWith(":base")) {
        this.fail("This SVG sets xml:base, so it isn't previewed. Source shows it.");
        return null;
      }
      if (value === null) {
        out.push(a);
        continue;
      }
      if (lower === "href" || lower.endsWith(":href") || lower === "src") {
        if (safeReference(value)) out.push(a);
        continue;
      }
      if (lower === "style" || /url\(|javascript:|\\|@import/i.test(value)) {
        const css = safeStyle(value);
        if (css === null) {
          this.fail("This SVG's styles use imports, escapes or outside files, so it isn't previewed. Source shows it.");
          return null;
        }
        out.push({ ...a, value: css });
        continue;
      }
      out.push(a);
    }
    return out;
  }
}

// The whole file at once, for tests and small drawings.
export function sanitizeSvg(text) {
  const job = new SvgSanitize(text);
  job.step();
  return job.result();
}
