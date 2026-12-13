// The settings this mod ships with, read by both the views (main.js) and the terminal link
// handler (link.js). mod.json's `settings` key overrides them; see mod.schema.json.
export const DEFAULT_SETTINGS = {
  refresh: { tree: "10s", file: "2s" },
  editors: /** @type {string[]} */ ([]),
  fileManager: { name: "", command: /** @type {string[]} */ ([]) },
  gutter: true,
  markdown: "preview",
  markdownImageHosts: /** @type {string[]} */ ([]),
  links: { enabled: true, roots: ["~/.config/herdr-app/mods"] },
};
