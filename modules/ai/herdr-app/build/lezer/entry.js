// Everything the editor in myazin-files takes from Lezer, bundled by build.sh into
// ../../mods/myazin-files/vendor/lezer.js. Each grammar is loaded through require() inside a
// function, so esbuild wraps it to run on first use: building every grammar's tables when the
// mod loads takes long enough for Herdr to interrupt the load.
// Everything goes through require(), so the grammars and this file share one copy of
// @lezer/common and @lezer/highlight; a second copy would carry its own node props, and no
// grammar's tokens would get a colour.
const common = require("@lezer/common");
const highlight = require("@lezer/highlight");
export const { Tree, TreeFragment, parseMixed } = common;
export const { tags, tagHighlighter, highlightTree } = highlight;

export const grammars = {
  javascript: () => require("@lezer/javascript").parser,
  php: () => require("@lezer/php").parser,
  go: () => require("@lezer/go").parser,
  rust: () => require("@lezer/rust").parser,
  html: () => require("@lezer/html").parser,
  htmlNesting: () => require("@lezer/html").configureNesting,
  css: () => require("@lezer/css").parser,
  sass: () => require("@lezer/sass").parser,
  markdown: () => require("@lezer/markdown").parser,
  markdownGFM: () => require("@lezer/markdown").GFM,
  markdownCode: () => require("@lezer/markdown").parseCode,
  python: () => require("@lezer/python").parser,
  json: () => require("@lezer/json").parser,
  yaml: () => require("@lezer/yaml").parser,
  xml: () => require("@lezer/xml").parser,
};
