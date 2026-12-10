/*
 * The HTML of a letter template: cleaned when saved, filled when a letter is
 * issued. Pure and client-safe.
 *
 * A template is typed in a rich-text editor, so it is HTML that one HR user
 * writes and others open and print. sanitizeLetterHtml() keeps only
 * formatting (paragraphs, bold, lists, tables, alignment, colours, sizes and
 * links to web or mail addresses) and drops everything that could run code or
 * load something: scripts, event handlers, frames, forms, images, styles with
 * url() and the like. Pictures reach a letter only through the template's own
 * image fields, which fillLetter() puts in.
 */

const ALLOWED_TAGS = new Set([
  "p", "div", "br", "span", "b", "strong", "i", "em", "u", "s", "strike", "del", "ins", "sub", "sup", "small", "big", "font",
  "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col",
  "a", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "blockquote", "pre", "center",
]);
const VOID_TAGS = new Set(["br", "hr", "col"]);
/** Dropped with everything inside them. */
const DROP_WITH_CONTENT = new Set(["script", "style", "iframe", "frame", "frameset", "object", "embed", "noscript", "noembed", "template", "svg", "math", "textarea", "select", "button", "head", "title", "xml", "applet", "audio", "video", "canvas", "map"]);

const COMMON_ATTRS = new Set(["style", "align", "dir"]);
const TAG_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  font: new Set(["color", "size", "face"]),
  table: new Set(["border", "cellpadding", "cellspacing", "width"]),
  td: new Set(["colspan", "rowspan", "width", "valign"]),
  th: new Set(["colspan", "rowspan", "width", "valign"]),
  col: new Set(["width", "span"]),
  colgroup: new Set(["span"]),
  ol: new Set(["start", "type"]),
  ul: new Set(["type"]),
};

const STYLE_PROPS = new Set([
  "color", "background-color", "font-size", "font-weight", "font-style", "font-family", "text-decoration", "text-decoration-line",
  "text-align", "text-indent", "text-transform", "line-height", "letter-spacing", "vertical-align", "white-space", "list-style-type",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-style", "border-width", "border-collapse", "border-spacing",
  "width", "min-width", "max-width", "height",
  "page-break-before", "page-break-after", "page-break-inside", "break-before", "break-after", "break-inside",
]);

const TAG_RE = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>?|<\?[^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Text between tags keeps its entities (it is already HTML) but never a bare < or >. */
function cleanText(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Reads the entities an attribute may hide a scheme or a url( behind. */
function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n", lpar: "(", rpar: ")" };
    return named[body.toLowerCase()] ?? whole;
  });
}

function safeHref(raw: string): string | null {
  // Browsers ignore control characters and whitespace inside a scheme ("java\tscript:").
  const value = decodeEntities(raw).replace(/[\u0000- \u007f-\u009f]/g, "");
  if (value === "") return null;
  if (/^(https?:|mailto:|tel:)/i.test(value) || value.startsWith("#")) return value;
  return null;
}

function safeStyle(raw: string): string | null {
  const value = decodeEntities(raw);
  if (/url\s*\(|expression|javascript:|vbscript:|@import|behavior|-moz-binding|[\\<>]|\/\*/i.test(value)) return null;
  const kept: string[] = [];
  for (const decl of value.split(";")) {
    const at = decl.indexOf(":");
    if (at < 0) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    const val = decl.slice(at + 1).trim();
    if (!STYLE_PROPS.has(prop) || val === "" || val.length > 200) continue;
    // position, z-index and friends are left out, so a template can't cover the page.
    kept.push(`${prop}: ${val}`);
  }
  return kept.length > 0 ? kept.join("; ") : null;
}

function cleanAttrs(tag: string, raw: string): string {
  const allowed = TAG_ATTRS[tag];
  const out: string[] = [];
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1].toLowerCase();
    if (!COMMON_ATTRS.has(name) && !allowed?.has(name)) continue;
    let value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name === "style") {
      const style = safeStyle(value);
      if (!style) continue;
      value = style;
    } else if (name === "href") {
      const href = safeHref(value);
      if (!href) continue;
      value = href;
    } else {
      value = decodeEntities(value);
      if (/[<>]|javascript:|url\s*\(/i.test(value) || value.length > 200) continue;
    }
    out.push(`${name}="${escapeHtml(value)}"`);
  }
  if (tag === "a" && out.some((a) => a.startsWith("href="))) out.push('target="_blank"', 'rel="noopener noreferrer"');
  return out.length > 0 ? ` ${out.join(" ")}` : "";
}

/** The template's HTML with only formatting left in it. */
export function sanitizeLetterHtml(html: string): string {
  let out = "";
  let at = 0;
  TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TAG_RE.exec(html)) !== null) {
    out += cleanText(html.slice(at, m.index));
    at = TAG_RE.lastIndex;
    const tagName = m[2]?.toLowerCase();
    if (!tagName) continue; // comment, doctype, CDATA, processing instruction
    const closing = m[1] === "/";
    if (DROP_WITH_CONTENT.has(tagName)) {
      if (closing) continue;
      const end = new RegExp(`</${tagName}\\s*>`, "ig");
      end.lastIndex = at;
      const found = end.exec(html);
      at = found ? end.lastIndex : html.length;
      TAG_RE.lastIndex = at;
      continue;
    }
    if (!ALLOWED_TAGS.has(tagName)) continue; // the tag goes, its text stays
    if (closing) {
      if (!VOID_TAGS.has(tagName)) out += `</${tagName}>`;
      continue;
    }
    out += `<${tagName}${cleanAttrs(tagName, m[3] ?? "")}>`;
  }
  out += cleanText(html.slice(at));
  return out.trim();
}

/** The visible text of some HTML, for "is the template empty?" checks and previews. */
export function htmlText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

const FIELD_RE = /\{\{\s*([A-Za-z][A-Za-z0-9]*)\s*\}\}/g;

/** The field keys a template uses, in order of first use. */
export function fieldsUsed(html: string): string[] {
  const seen = new Set<string>();
  for (const m of html.matchAll(FIELD_RE)) seen.add(m[1]);
  return [...seen];
}

/**
 * Puts the values into a (sanitised) template: `text` values are escaped,
 * `html` values (images, the salary table) are written as they are, so they
 * must be built by the server. A field with no value in either is left as
 * typed, so a misspelt one shows on the letter instead of vanishing.
 */
export function fillLetter(html: string, values: { text: Record<string, string>; html: Record<string, string> }): string {
  return html.replace(FIELD_RE, (whole, key: string) => {
    if (Object.prototype.hasOwnProperty.call(values.html, key)) return values.html[key];
    if (Object.prototype.hasOwnProperty.call(values.text, key)) return escapeHtml(values.text[key]);
    return whole;
  });
}
