// What each class really declares in the compiled CSS, and the class lists the project writes.
import fs from "node:fs";
import path from "node:path";
import { parseCss, walk } from "./css-parse.mjs";

const SHORTHANDS = {
  padding: ["padding-top", "padding-right", "padding-bottom", "padding-left"],
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  margin: ["margin-top", "margin-right", "margin-bottom", "margin-left"],
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  inset: ["top", "right", "bottom", "left"],
  "inset-inline": ["left", "right"],
  "inset-block": ["top", "bottom"],
  "border-width": ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"],
  "border-inline-width": ["border-left-width", "border-right-width"],
  "border-block-width": ["border-top-width", "border-bottom-width"],
  "border-color": ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"],
  "border-style": ["border-top-style", "border-right-style", "border-bottom-style", "border-left-style"],
  "border-radius": [
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-left-radius",
    "border-bottom-right-radius",
  ],
  "border-start-start-radius": ["border-top-left-radius"],
  "border-start-end-radius": ["border-top-right-radius"],
  "border-end-start-radius": ["border-bottom-left-radius"],
  "border-end-end-radius": ["border-bottom-right-radius"],
  overflow: ["overflow-x", "overflow-y"],
  gap: ["row-gap", "column-gap"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "grid-column": ["grid-column-start", "grid-column-end"],
  "grid-row": ["grid-row-start", "grid-row-end"],
};

const expand = (prop) => (SHORTHANDS[prop] ? SHORTHANDS[prop].flatMap(expand) : [prop]);
const unescape = (s) => s.replace(/\\(.)/g, "$1");
const NAME = String.raw`(?:\\.|[\w-]|[^\x00-\x7F])+`;

/** @returns {Map<string, Map<string, Map<string, { value: string, order: number }>>>}
 *  class -> condition -> longhand property -> its value and the rule's position in the CSS (later wins) */
export function loadIndex({ cssText, prefix }) {
  const root = parseCss(cssText);
  // `.tw\:flex` in the CSS: the prefix is followed by an escaped colon
  const classRe = new RegExp(String.raw`\.(${prefix ? String.raw`${prefix}\\:` : ""}${NAME})`, "g");

  // Registered vars (@property) are Tailwind's plumbing (--tw-translate-x, --tw-leading…): a declaration made only of
  // them composes other utilities and says nothing about which class wins
  const plumbing = new Set();
  walk(root, (n) => n.type === "atrule" && n.name === "property" && plumbing.add(n.params.trim()));
  const isPlumbing = (value) => {
    const first = value.match(/^var\((--[\w-]+)/);
    return Boolean(first && plumbing.has(first[1]));
  };

  // Tailwind 4 nests (`.x { &:hover { … } }`): resolve `&` against the parent rule's selectors
  const resolved = new Map();
  const selectorsOf = (rule) => {
    if (resolved.has(rule)) return resolved.get(rule);
    let parent = rule.parent;
    while (parent?.type === "atrule") parent = parent.parent;
    const sels =
      parent?.type === "rule"
        ? selectorsOf(parent).flatMap((p) =>
            rule.selectors.map((s) => (s.includes("&") ? s.replaceAll("&", p) : `${p} ${s}`)),
          )
        : rule.selectors;
    resolved.set(rule, sels);
    return sels;
  };

  const classes = new Map();
  let order = 0;
  walk(root, (rule) => {
    if (rule.type !== "rule") return;
    order++;
    const chain = [];
    for (let p = rule.parent; p && p.type !== "root"; p = p.parent) {
      if (p.type === "atrule" && /keyframes/.test(p.name)) return;
      if (p.type === "atrule" && p.name !== "layer") chain.unshift(`@${p.name} ${p.params}`);
    }
    const props = new Map();
    for (const d of rule.nodes) {
      if (d.type !== "decl" || (!d.prop.startsWith("--") && isPlumbing(d.value))) continue;
      expand(d.prop).forEach((p) => props.set(p + (d.important ? " !important" : ""), d.value.trim()));
    }
    for (const sel of selectorsOf(rule)) {
      // The styled element's class is the last one: `:where(.group):hover .group-hover\:x`
      const m = [...sel.matchAll(classRe)].at(-1);
      if (!m) continue;
      const name = unescape(m[1]);
      if (!classes.has(name)) classes.set(name, new Map());
      if (!props.size) continue;
      const ctx = `${chain.join(" ")} | ${sel.replace(m[0], "&")}`.trim();
      const ctxs = classes.get(name);
      if (!ctxs.has(ctx)) ctxs.set(ctx, new Map());
      props.forEach((value, p) => ctxs.get(ctx).set(p, { value, order }));
    }
  });
  return classes;
}

/** Files to scan; `withSkipped` keeps the --exclude ones (their stylesheets still define classes) */
export function sourceFiles({ root, include, excluded, extensions, cssPath, skip = [] }, { withSkipped = false } = {}) {
  const out = new Set();
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") && e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!excluded.has(e.name)) visit(p);
      } else if (extensions.includes(path.extname(e.name)) && p !== cssPath) out.add(p);
    }
  };
  include.forEach(visit);
  const skipped = (p) => skip.some((s) => path.relative(root, p).includes(s));
  return [...out].filter((p) => withSkipped || !skipped(p));
}

const lineOf = (src, index) => src.slice(0, index).split("\n").length;

// Template expressions say nothing about classes the scripts can check, nor does a name built from one
// (`text-block--{{ size }}`): drop the whole glued token
const stripExpressions = (v) =>
  v.replace(/[^\s"'`]*(?:\{\{.*?\}\}|\$\{.*?\}|<\?(?:php|=)?.*?\?>|<%=?.*?%>)[^\s"'`]*/gs, " ");

// A `{% if %}` class value is one list per path: the classes outside any tag, plus each branch on its own (an `if`
// and its `else` never meet on the page). Liquid, Jinja, Twig, Nunjucks
function variants(value) {
  value = stripExpressions(value);
  const base = [];
  const branches = [];
  let depth = 0;
  let current = null;
  for (const part of value.split(/(\{%-?.*?-?%\})/s)) {
    const tag = part.match(/^\{%-?\s*(\w+)/)?.[1];
    if (tag) {
      if (/^(if|unless|case|for)$/.test(tag)) {
        depth++;
        if (depth === 1) branches.push((current = []));
      } else if (/^(elsif|elif|else|when)$/.test(tag) && depth === 1) branches.push((current = []));
      else if (/^end/.test(tag)) depth = Math.max(0, depth - 1);
      continue;
    }
    const tokens = part.split(/\s+/).filter(Boolean);
    (depth === 0 ? base : (current ?? base)).push(...tokens);
  }
  return branches.length ? branches.map((b) => [...base, ...b]) : [base];
}

/** @returns {Array<{ file, line, lists: string[][], kind: "markup" | "apply" | "string" }>} */
export function classLists(cfg) {
  const out = [];
  const { prefix, root } = cfg;
  for (const file of sourceFiles(cfg)) {
    const src = fs.readFileSync(file, "utf8");
    const rel = path.relative(root, file);
    const ext = path.extname(file);
    if (ext === ".css") {
      for (const m of src.matchAll(/@apply\s+([^;]+);/g))
        out.push({ file: rel, line: lineOf(src, m.index), lists: [m[1].trim().split(/\s+/)], kind: "apply" });
      continue;
    }
    // class="…", className="…", className={"…"}, class: '…' (Liquid filters, object literals)
    for (const m of src.matchAll(/\bclass(?:Name)?\s*(?:=|:)\s*\{?\s*(["'`])([\s\S]*?)\1/g))
      out.push({ file: rel, line: lineOf(src, m.index), lists: variants(m[2]), kind: "markup" });
    // With a prefix, a string made only of prefixed classes is a class list too (classList.add("tw:hidden"), clsx)
    if (prefix && /\.(m?[jt]sx?|vue|svelte|astro)$/.test(ext)) {
      const re = new RegExp(String.raw`["'\`]((?:${prefix}:[^\s"'\`]+\s*)+)["'\`]`, "g");
      for (const m of src.matchAll(re))
        out.push({ file: rel, line: lineOf(src, m.index), lists: [m[1].trim().split(/\s+/)], kind: "string" });
    }
  }
  return out;
}
