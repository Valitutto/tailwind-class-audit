// What each class really declares in the compiled CSS, and the class lists the project writes.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveFromProject } from "./config.mjs";
import { parseCss, walk } from "./css-parse.mjs";

const SIDES = ["top", "right", "bottom", "left"];
// shortcut: logical start/end read as left/right (a left-to-right page); an RTL page swaps them, upgrade if one is audited
const AXES = {
  "": SIDES, "-inline": ["left", "right"], "-block": ["top", "bottom"],
  "-inline-start": ["left"], "-inline-end": ["right"], "-block-start": ["top"], "-block-end": ["bottom"],
};
const SHORTHANDS = {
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
// padding, padding-inline, padding-inline-start…, the same for margin, scroll-*, inset and border-*-width/color/style
for (const [axis, sides] of Object.entries(AXES)) {
  for (const p of ["padding", "margin", "scroll-padding", "scroll-margin"])
    SHORTHANDS[p + axis] = sides.map((s) => `${p}-${s}`);
  SHORTHANDS[`inset${axis}`] = sides;
  for (const k of ["width", "color", "style"]) SHORTHANDS[`border${axis}-${k}`] = sides.map((s) => `border-${s}-${k}`);
}

const expand = (prop) => (SHORTHANDS[prop] ? SHORTHANDS[prop].flatMap(expand) : [prop]);
const unescape = (s) => s.replace(/\\(.)/g, "$1");
const NAME = String.raw`(?:\\.|[\w-]|[^\x00-\x7F])+`;

/** Every class name a stylesheet (or a `<style>` block, a `querySelector`) mentions */
export const cssClassNames = (text) =>
  new Set([...text.matchAll(new RegExp(String.raw`\.(${NAME})`, "g"))].map((m) => unescape(m[1])));

// <style>, and Liquid's {% style %} / {% stylesheet %}
const STYLE =
  /<style\b[^>]*>[\s\S]*?<\/style>|\{%-?\s*style(?:sheet)?\s*-?%\}[\s\S]*?\{%-?\s*endstyle(?:sheet)?\s*-?%\}/g;
// querySelector(".x"), closest(".x"), matches(".x"), $(".x")
const SELECTOR_CALL = /(?:\b(?:querySelector(?:All)?|closest|matches)|\$)\(\s*(["'`])(.*?)\1/g;
/** The CSS a file holds: all of a stylesheet; a template's or a script's `<style>` blocks and selector strings, not
 *  its text (`item.title`, `www.site.com`, Angular's `[class.x]` define no class) */
export const cssOf = (file, src) =>
  file.endsWith(".css")
    ? src
    : [...[...src.matchAll(STYLE)].map((m) => m[0]), ...[...src.matchAll(SELECTOR_CALL)].map((m) => m[2])].join("\n");

// Each file is read once, however many scripts or passes ask for it
const sources = new Map();
export const readSource = (file) => {
  if (!sources.has(file)) sources.set(file, fs.readFileSync(file, "utf8"));
  return sources.get(file);
};

/** A string matched as itself inside a RegExp */
export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A class token as a whole word of a class list (an attribute, a literal, an `@apply …;`): not the `p-4` inside
 *  `md:p-4` or `p-4.5` */
const tokenRe = (token) =>
  new RegExp(String.raw`(?<![^\s"'\x60{}>%])${escapeRe(token)}(?![^\s"'\x60{}<%;])`, "g");

/** `tw:md:-mt-[12px]!` -> variants `tw:md:`, base `-mt-[12px]!`, bare `-mt-[12px]`, bang `!` (Tailwind 4 writes it
 *  last, Tailwind 3 first): cut at the last colon outside brackets */
export function splitVariants(token) {
  let depth = 0;
  let cut = 0;
  for (let i = 0; i < token.length; i++) {
    if (token[i] === "[" || token[i] === "(") depth++;
    else if (token[i] === "]" || token[i] === ")") depth--;
    else if (token[i] === ":" && depth === 0) cut = i + 1;
  }
  const base = token.slice(cut);
  const bare = base.replace(/^!|!$/, "");
  return { variants: token.slice(0, cut), base, bare, bang: bare === base ? "" : "!" };
}

/** @returns {Map<string, Map<string, Map<string, { value: string, important: boolean, order: number }>>>}
 *  class -> condition -> longhand property -> its value, `!important`, and the rule's position in the CSS (later
 *  wins between two of the same importance) */
export const loadIndex = once(buildIndex);

/** The condition of a rule with no media query and no state: the element itself */
export const BASE = "| &";

// audit.mjs runs every check on one config: what they share is built once per config
function once(build) {
  const built = new WeakMap();
  return (cfg) => {
    if (!built.has(cfg)) built.set(cfg, build(cfg));
    return built.get(cfg);
  };
}

/** The compiled CSS, parsed */
export const compiledCss = once((cfg) => parseCss(cfg.cssText));

/** Every source file, --exclude ones too (their stylesheets still define classes) */
export const allSources = once((cfg) => sourceFiles(cfg, { withSkipped: true }));

/** Every stylesheet under the root, wherever it lives (assets/, styles/…), --exclude ones too */
export const stylesheets = once((cfg) =>
  sourceFiles({ ...cfg, include: [cfg.root], extensions: [".css"] }, { withSkipped: true }),
);

/** Tailwind's own design system, from the project's install: it knows every class, not only the ones the build saw.
 *  `valid(token)` says whether Tailwind generates the class. A promise of null without the project's
 *  @tailwindcss/node or an entry CSS */
export const tailwindDesignSystem = once(async (cfg) => {
  const entry = cfg.input ?? stylesheets(cfg).find((f) => /@import\s+["']tailwindcss["']/.test(readSource(f)));
  const file = entry && resolveFromProject(cfg, "@tailwindcss/node");
  if (!file) return null;
  try {
    const node = await import(pathToFileURL(file).href);
    const load = node.__unstable__loadDesignSystem ?? node.default?.__unstable__loadDesignSystem;
    const ds = await load(readSource(entry), { base: path.dirname(entry) });
    const validity = new Map();
    ds.valid = (t) => {
      if (!validity.has(t)) validity.set(t, Boolean(ds.candidatesToCss([t])[0]));
      return validity.get(t);
    };
    return ds;
  } catch (e) {
    if (cfg.input) console.error(`--input ${path.relative(cfg.root, entry)}: ${e.message.split("\n")[0]}`);
    return null;
  }
});

/** A rule's declarations by longhand property; `skip` drops some (Tailwind's plumbing) */
export function declarations(nodes, skip = () => false) {
  const props = new Map();
  for (const d of nodes)
    if (d.type === "decl" && !skip(d))
      expand(d.prop).forEach((p) => props.set(p, { value: d.value.trim(), important: d.important }));
  return props;
}

/** What the base layer gives an element by its tag (`hr { border-top-width: 1px }` in preflight): tag -> properties */
export const tagStyles = once((cfg) => {
  const tags = new Map();
  walk(compiledCss(cfg), (rule) => {
    // The base layer, or the entry CSS's own rules outside any layer (`nav { display: flex }`)
    if (rule.type !== "rule" || !(rule.parent.type === "root" || rule.parent.params === "base")) return;
    const props = declarations(rule.nodes);
    for (const sel of rule.selectors) {
      // `hr`, or a tag narrowed by attributes (`input:where([type='text'])` in @tailwindcss/forms): counted for the tag
      const tag = sel.match(/^([a-z][\w-]*)(?=$|:where\()/)?.[1];
      if (!tag) continue;
      if (!tags.has(tag)) tags.set(tag, new Map());
      props.forEach((decl, p) => tags.get(tag).set(p, decl));
    }
  });
  return tags;
});

function buildIndex(cfg) {
  const { prefix } = cfg;
  const root = compiledCss(cfg);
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
      // `md:` is `(width >= 48rem)`, `min-[768px]:` is `(width >= 768px)`: one unit makes them the same condition
      if (p.type === "atrule" && p.name !== "layer")
        chain.unshift(`@${p.name} ${p.params.replace(/(\d*\.?\d+)px\b/g, (_, n) => `${n / 16}rem`)}`);
    }
    const props = declarations(rule.nodes, (d) => !d.prop.startsWith("--") && isPlumbing(d.value));
    for (const sel of selectorsOf(rule)) {
      // The styled element's class is the last one (`:where(.group):hover .group-hover\:x`), once the classes of
      // other elements are dropped: `:where(.dark, .dark *)`, `:has(.x)`, `:not(.x)` stuck to a class. A leading
      // `:where(.space-y-4 > …)` holds the class itself. An arbitrary variant styling a descendant
      // (`.\[\&_\.foo\]\:p-2 .foo`) is the class whose name holds the `&`
      const own = sel.replace(/(?<=[^\s(,>~+]):(?:where|has|not)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "");
      const found = [...own.matchAll(classRe)];
      const m = found.find((x) => x[1].includes("\\&")) ?? found.at(-1);
      if (!m) continue;
      const name = unescape(m[1]);
      if (!classes.has(name)) classes.set(name, new Map());
      if (!props.size) continue;
      const ctx = `${chain.join(" ")} | ${sel.replace(m[0], "&")}`.trim();
      const ctxs = classes.get(name);
      if (!ctxs.has(ctx)) ctxs.set(ctx, new Map());
      props.forEach((decl, p) => ctxs.get(ctx).set(p, { ...decl, order }));
    }
  });
  return classes;
}

/** Files to scan; `withSkipped` keeps the --exclude ones (their stylesheets still define classes) */
function sourceFiles({ root, include, excluded, extensions, cssPath, skip = [] }, { withSkipped = false } = {}) {
  const out = new Set();
  const wanted = (p) => extensions.includes(path.extname(p)) && p !== cssPath;
  const visit = (dir) => {
    // `dist`, `build`… are output only at the root or beside a package.json: `app/build/` may be a route
    const holdsOutput = dir === root || fs.existsSync(path.join(dir, "package.json"));
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") && e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const output = excluded.has(e.name) && (holdsOutput || e.name === "node_modules");
        if (!output) visit(p);
      } else if (wanted(p) && fs.existsSync(p)) out.add(p); // existsSync: a symlink whose target is gone
    }
  };
  // `--include page.html`: a named file is scanned as itself
  for (const p of include)
    if (fs.statSync(p).isDirectory()) visit(p);
    else if (wanted(p)) out.add(p);
  return [...out].filter((p) => withSkipped || !isSkipped({ root, skip }, p));
}

/** Whether --exclude leaves a file out; `--exclude legacy/` is written with `/` on every platform */
export const isSkipped = ({ root, skip = [] }, p) =>
  skip.some((s) => path.relative(root, p).split(path.sep).join("/").includes(s));

// The line of a position, by binary search over the line starts (a big template has thousands of matches)
export function lineIndex(src) {
  const starts = [0];
  for (let i = src.indexOf("\n"); i !== -1; i = src.indexOf("\n", i + 1)) starts.push(i + 1);
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

// Template expressions say nothing about classes the scripts can check, nor does a name built from one
// (`text-block--{{ size }}`): drop the whole glued token. A token ending in `-` is half a name too, the other half
// joined with `+` (`"text-" + size`): no Tailwind class ends in `-`
const stripExpressions = (v) =>
  v
    .replace(/[^\s"'`]*(?:\{\{.*?\}\}|\$\{.*?\}|<\?(?:php|=)?.*?\?>|<%=?.*?%>)[^\s"'`]*/gs, " ")
    .replace(/[^\s"'`]*-(?=[\s"'`]|$)/g, " ");

// Branch tags: `{% if %}` (Liquid, Jinja, Twig, Nunjucks), `@if(…)` (Blade), `<% if %>` (ERB), `<?php if: ?>`
const TAGS =
  /(\{%-?.*?-?%\}|@(?:if|elseif|unless)\s*\((?:[^()]|\([^()]*\))*\)|@(?:else|endif|endunless)\b|<%-?\s*(?:if|elsif|else|unless|end)\b.*?%>|<\?php\s+(?:if|elseif|else|endif)\b.*?\?>)/s;

// Only the end of a branch closes it: `{% endcomment %}` or `{% endcapture %}` inside an `if` doesn't
const CLOSE = /^end(?:if|unless|case|for)?$/; // bare `end`: ERB

// A class value with branch tags is one list per path through them: an `if` and its `else` never meet on the page,
// at any depth, while sibling blocks do
export function variants(value) {
  // Odd parts are the tags `split` captured; expressions are stripped from the text between them
  const parts = value.split(TAGS).map((part, k) => (k % 2 ? part : stripExpressions(part)));
  const tagOf = (k) => (k % 2 ? parts[k].match(/^(?:\{%-?|@|<%-?|<\?php)\s*(\w+)/)[1] : undefined);
  // shortcut: paths cut at 256, so a value with 9+ sibling if/else blocks is checked only in part
  const join = (paths, alts) => paths.flatMap((p) => alts.map((a) => [...p, ...a])).slice(0, 256);
  let i = 0;
  // Paths up to the next branch tag (`else`, `when`, `end…`), left at parts[i]
  const sequence = () => {
    let paths = [[]];
    for (; i < parts.length; i++) {
      const tag = tagOf(i);
      if (!tag) paths = join(paths, [parts[i].split(/\s+/).filter(Boolean)]);
      else if (/^(if|unless|case|for)$/.test(tag)) {
        i++;
        const alts = [];
        for (;;) {
          alts.push(...sequence());
          const next = i < parts.length ? tagOf(i) : undefined;
          if (!next || CLOSE.test(next)) break;
          i++;
        }
        paths = join(paths, alts);
      } else if (/^(elsif|elif|elseif|else|when)$/.test(tag) || CLOSE.test(tag)) return paths;
    }
    return paths;
  };
  let paths = [[]];
  // A stray `else` or `end…` (unbalanced markup) only separates tokens
  for (; i < parts.length; i++) paths = join(paths, sequence());
  return paths;
}

// class="…", className="…", className={"…"}, class: '…' (Liquid filters, object literals); a `{% %}` or `{{ }}` tag
// inside the value may hold the same quote (`{% if t == "x" %}`). The three branches never overlap, so an unclosed
// attribute fails in linear time instead of backtracking through every tag
const CLASS_ATTR =
  /\bclass(?:Name)?\s*(?:=|:)\s*\{?\s*(["'`])((?:\{%(?:(?!%\})[\s\S])*%\}|\{\{(?:(?!\}\})[\s\S])*\}\}|(?!\1|\{[{%])[\s\S])*?)\1/g;

// Index just past the bracket that closes the one at `open`, skipping strings and comments (a `don't` in one would
// open a string); -1 when it never closes
function closing(src, open) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  // The last character of the next `end`: the loop's i++ steps past it
  const skipTo = (from, end) => {
    const at = src.indexOf(end, from);
    return at === -1 ? src.length : at + end.length - 1;
  };
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") i = skipTo(i, "\n");
    else if (c === "/" && src[i + 1] === "*") i = skipTo(i + 2, "*/");
    else if (c === '"' || c === "'" || c === "`") {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === "\\") i++;
    } else if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return i + 1;
    }
  }
  return -1;
}

// The string literals of an expression (`active ? "p-2" : "p-4"`, `{ "p-2": on }`, `cn("a", b && "c")`), one list
// each: which of them apply together depends on values the scripts can't see. Comments are matched only to be
// dropped, so the quote in a `// don't` opens no string
const LITERAL = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(["'`])((?:\\.|(?!\1)[^\\])*)\1/g;
const literals = (text) =>
  [...text.matchAll(LITERAL)].filter((m) => m[1]).map((m) => ({
    index: m.index,
    length: m[0].length,
    tokens: stripExpressions(m[2]).split(/\s+/).filter(Boolean),
  }));

// An expression in a class attribute: the classes it adds are unknown
const EXPRESSION = /\{\{|\$\{|<\?(?:php|=)|<%=/;
// `className={"a " + b}`: a `+` after the string adds classes the scripts can't see. Sticky: no copy of the file's rest
const JOINED = /\s*\+/y;
const SCRIPT = /\.(m?[jt]sx?|vue|svelte|astro|mdx|heex|ex)$/;
// cn() (shadcn), clsx, classnames, cva and tv (variants), tailwind-merge
const CLASS_CALL = /\b(?:cn|clsx|cx|classnames|classNames|cva|tv|twMerge|twJoin)\s*\(/g;
// className={…}, class={…} (Svelte), class:list={…} (Astro), when the value isn't a plain string
const CLASS_EXPRESSION = /\bclass(?:Name|:list)?\s*=\s*\{(?!\s*["'`])/g;

/** @returns {Array<{ file, lists: string[][], kind: "markup" | "expression" | "apply" | "string",
 *  offsetOf(token, nth?): number, lineOf(token, nth?): number, tag?: string, styled?: boolean, popover?: boolean,
 *  dynamic?: boolean, branched?: boolean }>}
 *  `offsetOf` and `lineOf` place a token's nth copy in the list (lists span lines); markup lists also give the
 *  element's tag, whether it has a `style` or a `popover` attribute, whether an expression was dropped, and whether
 *  the value has branch tags (with either, `offsetOf` is always -1: no offset is safe to edit) */
export const classLists = once(readLists);

function readLists(cfg) {
  const out = [];
  const { prefix, root } = cfg;
  for (const file of sourceFiles(cfg)) {
    // Built bundles (`public/js/app.js`) repeat the sources' classes at lines nobody edits
    if (/\.min\.\w+$/.test(file)) continue;
    const src = readSource(file);
    if (/[#@] sourceMappingURL=/.test(src)) continue;
    const rel = path.relative(root, file);
    const ext = path.extname(file);
    const lineAt = lineIndex(src);
    const push = (index, length, lists, kind, extra) => {
      // Where a token's nth copy sits in the file, inside this list only (not in the element's text)
      const offsetOf = (token, nth = 0) => {
        const re = tokenRe(token);
        re.lastIndex = index;
        for (let m, k = 0; (m = re.exec(src)) && m.index < index + length; k++) if (k === nth) return m.index;
        return -1;
      };
      const lineOf = (token, nth = 0) => {
        const at = offsetOf(token, nth);
        return lineAt(at === -1 ? index : at);
      };
      // An expression or a branch tag may hold copies the list doesn't (`{{ x | default: 'p-2' }}`,
      // `{% if size == 'p-2' %}`): no offset is safe to edit, so --fix leaves the list alone
      const offset = extra?.dynamic || extra?.branched ? () => -1 : offsetOf;
      out.push({ file: rel, lists, kind, ...extra, offsetOf: offset, lineOf });
    };
    const pushLiterals = (text, offset) =>
      literals(text).forEach((l) => l.tokens.length && push(offset + l.index, l.length, [l.tokens], "expression"));
    const pushCalls = (re) => {
      for (const m of src.matchAll(re)) {
        const open = m.index + m[0].length - 1;
        const end = closing(src, open);
        if (end > 0) pushLiterals(src.slice(open, end), open);
      }
    };

    // @apply in a stylesheet, or in the <style> block of a component
    const component = /\.(vue|svelte|astro)$/.test(file);
    const styles = ext === ".css" ? [{ 0: src, index: 0 }] : component ? src.matchAll(STYLE) : [];
    for (const block of styles)
      for (const m of block[0].matchAll(/@apply\s+([^;]+);/g))
        push(block.index + m.index, m[0].length, [m[1].trim().split(/\s+/)], "apply");
    if (ext === ".css") continue;
    for (const m of src.matchAll(CLASS_ATTR)) {
      // :class="…" (Vue, Alpine) holds an expression, not a list
      if (src[m.index - 1] === ":") pushLiterals(m[2], m.index + m[0].indexOf(m[1]) + 1);
      // A JS string building HTML ('<i class="' + (on ? 'is-on' : '') + '">'): the value is code, not a list
      else if (/^\s*["'`]\s*\+|\+\s*["'`]\s*$/.test(m[2])) continue;
      else {
        const open = src.slice(src.lastIndexOf("<", m.index), m.index);
        const end = m.index + m[0].length;
        // The element's other attributes
        const attrs = open + src.slice(end, src.indexOf(">", end));
        JOINED.lastIndex = end;
        // data-menu-open-class="…" holds classes a script toggles on together: checked as one list, but not as the
        // element's whole list (no "no effect")
        const kind = src[m.index - 1] === "-" ? "expression" : "markup";
        push(m.index, m[0].length, variants(m[2]), kind, {
          tag: open.match(/^<([\w-]+)/)?.[1]?.toLowerCase(),
          // style="…", and bound: :style / v-bind:style (Vue, Alpine), style:position (Svelte), style={…} (JSX)
          styled: /(?:\s|:)style\b/.test(attrs),
          // the browser's own stylesheet makes a popover `position: fixed`
          popover: /\spopover\b/.test(attrs),
          dynamic: EXPRESSION.test(m[2]) || JOINED.test(src),
          branched: TAGS.test(m[2]),
        });
      }
    }
    // [ngClass]="{ 'p-2': on }" and [class]="…" (Angular) hold an expression; [class.p-2]="on" toggles one class
    for (const m of src.matchAll(/\[(?:ngClass|class)\]\s*=\s*(["'])([\s\S]*?)\1/g))
      pushLiterals(m[2], m.index + m[0].indexOf(m[1]) + 1);
    for (const m of src.matchAll(/\[class\.([^\]\s=]+)\]/g)) push(m.index, m[0].length, [[m[1]]], "expression");
    if (SCRIPT.test(file)) {
      pushCalls(CLASS_CALL);
      pushCalls(CLASS_EXPRESSION);
    }
    // class:p-2={on} (Svelte) toggles one class
    if (ext === ".svelte")
      for (const m of src.matchAll(/\bclass:(?!list\b)([^\s=>{}"'\/]+)/g))
        push(m.index, m[0].length, [[m[1]]], "expression");
    // @class(['p-4', 'font-bold' => $active]) (Blade)
    if (ext === ".php") pushCalls(/@class\s*\(/g);
    // With a prefix, a string made only of prefixed classes is a class list too (classList.add("tw:hidden"))
    if (prefix && SCRIPT.test(file)) {
      const re = new RegExp(String.raw`["'\`]((?:${prefix}:[^\s"'\`]+\s*)+)["'\`]`, "g");
      for (const m of src.matchAll(re)) push(m.index, m[0].length, [m[1].trim().split(/\s+/)], "string");
    }
  }
  return out;
}
