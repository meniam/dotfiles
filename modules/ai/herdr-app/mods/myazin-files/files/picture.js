// Zoom and pan for a picture in a box, as plain numbers (views/previews.js draws them).
// A view is { scale, x, y, fit }: the picture's top left corner sits at (x, y) in the box
// and is drawn `scale` times its natural size. `fit` follows the box as it resizes.

export const MIN_SCALE = 0.02;
export const MAX_SCALE = 32;
export const STEP = 1.25;
// Room around a fitted picture, in pixels.
export const FIT_MARGIN = 16;

const clampScale = (scale) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale));

export function fitScale(size, box) {
  if (!size?.width || !size?.height || !box?.width || !box?.height) return 1;
  const w = Math.max(1, box.width - FIT_MARGIN * 2);
  const h = Math.max(1, box.height - FIT_MARGIN * 2);
  return clampScale(Math.min(w / size.width, h / size.height));
}

// Along one axis: a picture smaller than the box is centred, a larger one can't leave a gap.
function place(offset, length, room) {
  if (length <= room) return (room - length) / 2;
  return Math.min(0, Math.max(room - length, offset));
}

export function clampView(view, size, box) {
  const w = size.width * view.scale;
  const h = size.height * view.scale;
  return { ...view, x: place(view.x, w, box.width), y: place(view.y, h, box.height) };
}

export const fitView = (size, box) => clampView({ scale: fitScale(size, box), x: 0, y: 0, fit: true }, size, box);

// Actual pixels, centred on what was in the middle of the box.
export function actualView(view, size, box) {
  return zoomAt(view, 1, { x: box.width / 2, y: box.height / 2 }, size, box);
}

// A new scale with the point under `at` (box coordinates) kept where it is.
export function zoomAt(view, scale, at, size, box) {
  const next = clampScale(scale);
  const ratio = next / view.scale;
  return clampView({ scale: next, x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio, fit: false }, size, box);
}

export const panBy = (view, dx, dy, size, box) => clampView({ ...view, x: view.x + dx, y: view.y + dy, fit: false }, size, box);

export const percent = (scale) => `${Math.round(scale * 100)}%`;

// A raster picture's size in pixels from its first bytes: PNG, GIF, BMP, WebP, JPEG.
// Null when the bytes aren't one of those or are cut short.
export function rasterSize(bytes) {
  const b = bytes;
  if (!b || b.length < 26) return null;
  const u16be = (i) => (b[i] << 8) | b[i + 1];
  const u32be = (i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  const u16le = (i) => b[i] | (b[i + 1] << 8);
  const i32le = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
  const ascii = (i, n) => String.fromCharCode(...b.subarray(i, i + n));
  if (b[0] === 0x89 && ascii(1, 3) === "PNG" && ascii(12, 4) === "IHDR") return sized(u32be(16), u32be(20));
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") return sized(u16le(6), u16le(8));
  if (ascii(0, 2) === "BM") return sized(i32le(18), Math.abs(i32le(22)));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP" && b.length >= 30) {
    const kind = ascii(12, 4);
    if (kind === "VP8X") return sized(1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
    if (kind === "VP8L" && b[20] === 0x2f) {
      const packed = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return sized(1 + (packed & 16383), 1 + ((packed >>> 14) & 16383));
    }
    if (kind === "VP8 " && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return sized(u16le(26) & 16383, u16le(28) & 16383);
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let pos = 2;
    while (pos + 9 < b.length) {
      if (b[pos] !== 0xff) return null;
      const marker = b[pos + 1];
      if (marker === 0xff) {
        pos++;
        continue;
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        pos += 2;
        continue;
      }
      const length = u16be(pos + 2);
      if (length < 2 || marker === 0xda || marker === 0xd9) return null;
      if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return sized(u16be(pos + 7), u16be(pos + 5));
      pos += 2 + length;
    }
  }
  return null;
}

const sized = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
