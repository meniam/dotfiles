import { isImage, isMarkdown } from "./model.js";

export const extOf = (path) => {
  const name = String(path ?? "").split("/").pop();
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
};
export const isTable = (path) => ["csv", "tsv", "tab", "psv"].includes(extOf(path));
export const isHtml = (path) => /\.(?:html?|xhtml)$/i.test(String(path ?? ""));
export const isSvg = (path) => /\.svg$/i.test(String(path ?? ""));
export const isPdf = (path) => extOf(path) === "pdf";
// A picture the image loader takes as it is (not SVG, which is sanitized first).
export const isRaster = (path) => isImage(path) && !isSvg(path);

// What a file is shown as.
export function kindOf(path) {
  if (isSvg(path)) return "svg";
  if (isImage(path)) return "image";
  if (isPdf(path)) return "pdf";
  if (isTable(path)) return "table";
  if (isHtml(path)) return "html";
  if (isMarkdown(path)) return "markdown";
  return "text";
}

// Kinds with a drawn view beside their source, switched per tab (`display`).
export const DRAWN = new Set(["table", "svg", "html"]);
