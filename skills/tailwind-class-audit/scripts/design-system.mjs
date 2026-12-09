#!/usr/bin/env node
// Classes that step outside the project's design system:
// - an arbitrary value (`text-[13px]`, `p-[12px]`, `bg-[#ff5500]`) where a theme token gives the same value, or
//   where no token does (an off-system size or colour to bring back to a step);
//   the nearest token is named (colours compared in OKLab, so a hex value finds an `oklch()` token);
// - an arbitrary container or breakpoint variant (`@[250px]:`, `min-[700px]:`) against the `--container-*` and
//   `--breakpoint-*` tokens, the same way (not fixed: a px width matches a rem token only at the default font size);
// - an arbitrary value Tailwind 4 writes bare (`z-[50]` is `z-50`, `bg-[var(--brand)]` is `bg-(--brand)`), and other
//   Tailwind 3 syntax (`!p-2` is `p-2!`, `flex-shrink-0` is `shrink-0`);
// - a keyword Tailwind has a class for (`w-[100%]` is `w-full`, `w-[50%]` is `w-1/2`, `h-[100vh]` is `h-screen`), an
//   arbitrary opacity modifier (`bg-black/[0.5]` is `bg-black/50`), a name Tailwind 4.1 renamed (`bg-left-top`);
// - classes one shorter class gives (`w-4 h-4` is `size-4`, `pt-2 pb-2` is `py-2`);
// - a class list that spells out a custom `@utility` (`rounded border bg-white` when `@utility field` holds them);
// - a custom `@utility` or `@theme` token of the project's stylesheets that nothing uses;
// - a Tailwind grey (`slate`, `gray`, `zinc`, `neutral`, `stone`) beside the one grey the project's `@theme` defines,
//   or, when it defines none, beside the grey three quarters of its grey classes use (`text-slate-600` among `gray-*`);
// - any other class Tailwind writes another way (`hover:[&[href]]:x` is `hover:[[href]]:x`, `[&>*]:p-2` is `*:p-2`):
//   Tailwind's own canonical form, the one IntelliSense suggests; needs the project's @tailwindcss/node 4.1.15+;
// - with --from-v3, a Tailwind 3 name that Tailwind 4 compiles to something else (`shadow-sm`, `rounded`, `ring`).
// `--fix` swaps the values a step gives exactly, the Tailwind 3 syntax, the canonical form, and one shorter class when
// Tailwind confirms it and no other class on the element sets the same property; not a `text-*` size (its token may
// carry a line height), a shadow, nor a px value for a rem step (`p-[12px]` for `p-3`: the same only at the
// browser's default font size).
// Theme tokens come from the `@theme` blocks of every stylesheet under the root, Tailwind's default theme when
// node_modules has it, and the compiled CSS.
// Usage: node design-system.mjs [--css <compiled.css>] [--input <entry.css>] [--prefix <p|none>] [--include a,b]
//                               [--exclude a,b] [--root <dir>] [--changed <base>] [--from-v3] [--fix] [--json]
//                               [--format github]
import path from "node:path";
import { finish, isMain, loadConfig, reporter, resolveFromProject } from "./config.mjs";
import {
  BASE, loadIndex, classLists, lineIndex, readSource, allSources, isSkipped, escapeRe, splitVariants, stylesheets,
  compiledCss, declarations, tailwindDesignSystem,
} from "./css-index.mjs";
import { parseCss, walk } from "./css-parse.mjs";

// Arbitrary values
const SPACING = new RegExp(
  String.raw`^(p[xytrblse]?|m[xytrblse]?|gap(-[xy])?|w|h|size|min-[wh]|max-[wh]|inset(-[xy])?|top|right|bottom|left|` +
    String.raw`start|end|space-[xy]|translate-[xy]|scroll-[mp][xytrblse]?|basis|indent|leading)$`,
);
const COLOR = new RegExp(
  String.raw`^(text|bg|border(-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|accent|caret|` +
    String.raw`divide|placeholder|shadow|inset-shadow)$`,
);
const NAMED = [
  [/^text$/, "text"],
  [/^rounded(-[trblse]{1,2})?$/, "radius"],
  [/^(max-w|min-w|w)$/, "container"],
  [/^tracking$/, "tracking"],
  [/^leading$/, "leading"],
  [/^font$/, "font-weight"],
  [/^shadow$/, "shadow"],
  [/^ease$/, "ease"],
  [/^blur$/, "blur"],
];
// An arbitrary size variant's lead -> the theme namespace it reads and the lead of its named form (`@max-[14rem]:` ->
// `@max-3xs:`)
const LEADS = {
  "@": ["container", "@"],
  "@min-": ["container", "@"],
  "@max-": ["container", "@max-"],
  "min-": ["breakpoint", ""],
  "max-": ["breakpoint", "max-"],
};
const isColor = (v) => /^(#[0-9a-f]{3,8}|(rgb|hsl|oklch|oklab|lab|lch)a?\(|color\()/i.test(v);
const isLength = (v) => /^-?(\d*\.)?\d+(px|rem)$|^0$/.test(v);
const rem = (v) => (v === "0" ? 0 : v.endsWith("rem") ? parseFloat(v) : parseFloat(v) / 16);
const normalize = (v) => {
  // `cubic-bezier(0.4,0,0.2,1)` is the theme's `cubic-bezier(0.4, 0, 0.2, 1)`
  v = v.trim().toLowerCase().replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ");
  const short = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : v;
};
const same = (a, b) =>
  isLength(a) && isLength(b) ? Math.abs(rem(a) - rem(b)) < 1e-6 : normalize(a) === normalize(b);
// px and rem match only at the browser's default font size: a swap between them is reported, never fixed
const sameUnit = (a, b) =>
  !isLength(a) || !isLength(b) || rem(a) === 0 || a.endsWith("px") === b.endsWith("px");

/** A colour as OKLab [L, a, b], or null for a value this can't read (`var(…)`, `color-mix(…)`) */
function oklab(value) {
  const v = normalize(value);
  const fn = v.match(/^([a-z]+)\((.*)\)$/);
  const args = fn ? fn[2].split(/[\s,/]+/).filter(Boolean) : [];
  // `oklch(from var(--x) l c h)` or a `none` channel has no number to read, like `var(…)`
  if (args.slice(0, 3).some((s) => Number.isNaN(parseFloat(s)))) return null;
  const num = (s, full = 1) => (s.endsWith("%") ? (parseFloat(s) / 100) * full : parseFloat(s));
  let rgb;
  const hex = v.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})?$/);
  // A see-through colour is no opaque token: `#00000080` is not `black`
  if ((hex?.[4] && hex[4] !== "ff") || (args[3] !== undefined && num(args[3]) < 1)) return null;
  if (hex) rgb = hex.slice(1, 4).map((h) => parseInt(h, 16) / 255);
  else if (fn?.[1] === "rgb" || fn?.[1] === "rgba") rgb = args.slice(0, 3).map((s) => num(s, 255) / 255);
  else if (fn?.[1] === "hsl" || fn?.[1] === "hsla") {
    const [h, sat, l] = [parseFloat(args[0]), num(args[1]), num(args[2])];
    const k = (n) => (n + h / 30) % 12;
    rgb = [0, 8, 4].map((n) => l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
  } else if (fn?.[1] === "oklch") {
    const [l, c, h] = [num(args[0]), num(args[1], 0.4), (parseFloat(args[2]) * Math.PI) / 180];
    return [l, c * Math.cos(h), c * Math.sin(h)];
  } else if (fn?.[1] === "oklab") return [num(args[0]), num(args[1], 0.4), num(args[2], 0.4)];
  else return null;
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
// ΔE in OKLab, ×100: under 0.5 the same colour written another way, about 2 a just visible difference
const deltaE = (x, y) => 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);

// Arbitrary values Tailwind 4 takes bare: [roots, value, the bare class]
const BARE = [
  [
    /^(z|order|grow|shrink|line-clamp|columns|col-span|row-span|col-start|col-end|row-start|row-end)$/,
    /^(-?)(\d+)$/,
    (r, m) => `${m[1]}${r}-${m[2]}`,
  ],
  [/^(duration|delay)$/, /^(\d*\.?\d+)(m?s)$/, (r, m) => whole(r, parseFloat(m[1]) * (m[2] === "s" ? 1000 : 1))],
  [/^opacity$/, /^(0?\.\d+|[01]|\d+%)$/, (r, m) => whole(r, num100(m[1]))],
  [/^scale(-[xy])?$/, /^(\d*\.?\d+%?)$/, (r, m) => whole(r, num100(m[1]))],
  [/^(rotate|skew(-[xy])?|hue-rotate)$/, /^(\d+)deg$/, (r, m) => `${r}-${m[1]}`],
  [/^grid-(cols|rows)$/, /^repeat\((\d+), ?minmax\(0, ?1fr\)\)$/, (r, m) => `${r}-${m[1]}`],
  [/^aspect$/, /^(\d+) ?\/ ?(\d+)$/, (r, m) => `${r}-${m[1]}/${m[2]}`],
  [
    /^(border(-[xytrblse])?|outline|outline-offset|ring|ring-offset|inset-ring|divide-[xy]|decoration|underline-offset)$/,
    /^(\d+)px$/,
    (r, m) => `${r}-${m[1]}`,
  ],
  [/^stroke$/, /^(\d+)$/, (r, m) => `${r}-${m[1]}`],
];
// Sizes Tailwind names: [roots, value, the class's value]
const KEYWORDS = [
  [
    /^(w|h|size|min-[wh]|max-[wh]|basis|inset(-[xy])?|top|right|bottom|left|start|end|translate-[xy])$/,
    /^(\d*\.?\d+)%$/,
    (m) => fraction(parseFloat(m[1])),
  ],
  [/^(w|min-w|max-w)$/, /^100(d|s|l)?vw$/, (m) => (m[1] ? `${m[1]}vw` : "screen")],
  [/^(h|min-h|max-h)$/, /^100(d|s|l)?vh$/, (m) => (m[1] ? `${m[1]}vh` : "screen")],
  [/^(w|h|size|min-[wh]|max-[wh])$/, /^(min|max|fit)-content$/, (m) => m[1]],
  [/^(w|h|size|basis|inset(-[xy])?|top|right|bottom|left|start|end)$/, /^auto$/, () => "auto"],
];
// `50%` is `1/2`, `100%` is `full`; null for a percentage no fraction up to twelfths gives (`33.3%`)
function fraction(pct) {
  if (pct === 100) return "full";
  if (pct === 0) return "0";
  for (let d = 2; d <= 12; d++) {
    const n = (pct * d) / 100;
    if (isWhole(n)) return `${Math.round(n)}/${d}`;
  }
  return null;
}

// A whole number, give or take float error
const isWhole = (n) => Math.abs(n - Math.round(n)) < 1e-9;
// `0.5` and `50%` are both 50
const num100 = (v) => (v.endsWith("%") ? parseFloat(v) : parseFloat(v) * 100);
// A bare class takes whole numbers: `opacity-[0.333]` has none (null: not judged)
const whole = (root, n) => (isWhole(n) ? `${root}-${Math.round(n)}` : null);

/** `tw:md:-mt-[12px]!` -> variants `tw:md:`, negative, root `mt`, value `12px`, type hint, important */
function arbitrary(token) {
  const { variants, bare, bang } = splitVariants(token);
  const m = bare.match(/^(-?)([a-z][a-z-]*?)-\[(?:([a-z-]+):)?([^\]]+)\]$/);
  if (!m) return null;
  // `m-[-4px]` is `-m-1`: the sign goes before the root, not into the step (`m--1` generates nothing). Not for
  // tracking: its theme holds negative tokens (`tracking-[-0.025em]` is `tracking-tight`)
  const value = m[4].replaceAll("_", " ");
  const flip = !m[1] && m[2] !== "tracking" && /^-[\d.]/.test(value);
  return { variants, neg: flip ? "-" : m[1], root: m[2], hint: m[3], value: flip ? value.slice(1) : value, bang };
}

// Old names Tailwind 4 still compiles, to the same look: [name, new name, the release that renamed it]
const RENAMED = [
  [/^flex-(grow|shrink)(-\d+)?$/, (m) => `${m[1]}${m[2] ?? ""}`, "3"],
  [/^overflow-ellipsis$/, () => "text-ellipsis", "3"],
  [/^decoration-(slice|clone)$/, (m) => `box-decoration-${m[1]}`, "3"],
  [/^bg-gradient-to-([trbl]{1,2})$/, (m) => `bg-linear-to-${m[1]}`, "3"],
  // The project may be on 4.0, which lacks the new name: only suggested when its Tailwind confirms it
  [/^(bg|object)-(left|right)-(top|bottom)$/, (m) => `${m[1]}-${m[3]}-${m[2]}`, "4.1"],
  [/^break-words$/, () => "wrap-break-word", "4.1"],
];

/** An old name or syntax in a class the build generates: `!p-2` -> `p-2!`, `flex-shrink-0` -> `shrink-0`,
 *  `bg-black/[0.5]` -> `bg-black/50`; { to, why } or null */
function outdated(token, ds) {
  const { variants, base, bare, bang } = splitVariants(token);
  for (const [re, to, release] of RENAMED) {
    const m = bare.match(re);
    if (!m) continue;
    const cls = `${variants}${to(m)}${bang}`;
    if (release === "3") return { to: cls, why: "Tailwind 3 syntax" };
    if (ds?.valid(cls)) return { to: cls, why: `renamed in Tailwind ${release}` };
    break;
  }
  // `bg-black/[0.5]` is `bg-black/50`; `/[0.333]` has no whole step
  const modifier = bare.match(/^(.+)\/\[(0?\.\d+|[01]|\d*\.?\d+%)\]$/);
  const pct = modifier && num100(modifier[2]);
  if (modifier && isWhole(pct))
    return { to: `${variants}${modifier[1]}/${Math.round(pct)}${bang}`, why: "arbitrary modifier" };
  return base.startsWith("!") ? { to: `${variants}${bare}!`, why: "Tailwind 3 syntax" } : null;
}

// Tailwind 3 names that Tailwind 4 still compiles, to something else: with --from-v3, the class with v3's look
const V3_LOOK = [
  [/^(shadow|drop-shadow|blur|backdrop-blur|rounded(?:-[trblse]{1,2})?)-sm$/, (m) => `${m[1]}-xs`],
  [/^(shadow|drop-shadow|blur|backdrop-blur|rounded(?:-[trblse]{1,2})?)$/, (m) => `${m[1]}-sm`],
  [/^outline-none$/, () => "outline-hidden"],
  [/^ring$/, () => "ring-3"],
];

// Two classes one class gives, same variants, same value: [first, second, the one class]
const PAIRS = [
  ["w", "h", "size"], ["px", "py", "p"], ["pt", "pb", "py"], ["pl", "pr", "px"], ["ps", "pe", "px"],
  ["mx", "my", "m"], ["mt", "mb", "my"], ["ml", "mr", "mx"], ["ms", "me", "mx"], ["gap-x", "gap-y", "gap"],
  ["top", "bottom", "inset-y"], ["left", "right", "inset-x"], ["start", "end", "inset-x"],
  ["inset-x", "inset-y", "inset"], ["scale-x", "scale-y", "scale"], ["overflow-x", "overflow-y", "overflow"],
  ["overscroll-x", "overscroll-y", "overscroll"], ["border-t", "border-b", "border-y"],
  ["border-l", "border-r", "border-x"], ["border-x", "border-y", "border"], ["rounded-t", "rounded-b", "rounded"],
  ["rounded-l", "rounded-r", "rounded"], ["rounded-tl", "rounded-tr", "rounded-t"],
  ["rounded-bl", "rounded-br", "rounded-b"], ["rounded-tl", "rounded-bl", "rounded-l"],
  ["rounded-tr", "rounded-br", "rounded-r"], ["scroll-px", "scroll-py", "scroll-p"],
  ["scroll-mx", "scroll-my", "scroll-m"],
];
const MEMBERS = [...new Set(PAIRS.flatMap(([a, b]) => [a, b]))].sort((a, b) => b.length - a.length);

/** The groups of classes in a list one class gives: [[`pt-2`, `pb-2`, `px-2`], `p-2`] */
function collapsible(list) {
  let items = [];
  for (const t of list) {
    const { variants, base, bare, bang } = splitVariants(t);
    const [, neg, body] = bare.match(/^(-?)(.*)$/);
    const root = MEMBERS.find((r) => body === r || body.startsWith(`${r}-`));
    if (!root) continue;
    const value = body.slice(root.length + 1);
    // The class is rebuilt around its new root: what goes before it, and a trailing `!`
    const [before, after] = base.startsWith("!") ? [`${variants}!${neg}`, ""] : [`${variants}${neg}`, bang];
    items.push({ root, value, key: `${before}|${value}|${after}`, before, after, from: [t] });
  }
  for (let merged = true; merged; ) {
    merged = false;
    for (const [a, b, c] of PAIRS)
      for (const x of items.filter((i) => i.root === a)) {
        // `w-screen h-screen` is 100vw by 100vh: no `size-screen` gives both
        const y = items.find((i) => i.root === b && i.key === x.key && !(c === "size" && x.value === "screen"));
        if (!y) continue;
        items = items.filter((i) => i !== x && i !== y);
        items.push({ ...x, root: c, from: [...x.from, ...y.from] });
        merged = true;
      }
  }
  return items
    .filter((i) => i.from.length > 1)
    .map((i) => [i.from, `${i.before}${i.root}${i.value ? `-${i.value}` : ""}${i.after}`]);
}

export async function check(cfg) {
  const classes = loadIndex(cfg);
  const ds = await tailwindDesignSystem(cfg);
  const { prefix } = cfg;
  const report = reporter(cfg, "design-system", "design-system findings");
  const withPrefix = (name) => (prefix ? `${prefix}:${name}` : name);

  // Theme tokens and custom utilities: Tailwind's default theme, the compiled CSS, then the project's stylesheets
  const tokens = new Map(); // --text-caption -> 0.8125rem; later sources win
  const utilities = new Map(); // field -> its declarations and @apply classes, as written
  const defined = new Map(); // a project's own token or utility -> the stylesheet that defines it
  const read = (tree, isCompiled, file) =>
    walk(tree, (n) => {
      if (n.type === "decl" && n.prop.startsWith("--")) {
        const layer = n.parent?.parent;
        const inTheme = isCompiled
          ? layer?.type === "atrule" && layer.name === "layer" && layer.params === "theme"
          : n.parent?.type === "atrule" && n.parent.name === "theme";
        const name = prefix && isCompiled ? n.prop.replace(`--${prefix}-`, "--") : n.prop;
        if (inTheme) tokens.set(name, n.value);
        // `@theme inline` tokens never reach the CSS as variables: their use can't be told from it
        if (inTheme && file && !/\binline\b/.test(n.parent.params)) defined.set(name, file);
      }
      // A functional utility (`tab-*`) has no single list to repeat
      if (n.type === "atrule" && n.name === "utility" && !n.params.endsWith("-*")) {
        if (!isCompiled) utilities.set(n.params, n);
        if (file) defined.set(`@${n.params}`, file);
      }
    });
  const defaults = resolveFromProject(cfg, "tailwindcss/theme.css");
  if (defaults) read(parseCss(readSource(defaults)), false);
  read(compiledCss(cfg), true);
  // An excluded stylesheet still gives tokens, but its own are never reported unused
  for (const f of stylesheets(cfg)) read(parseCss(readSource(f)), false, isSkipped(cfg, f) ? undefined : f);

  // Theme names in one namespace (--text-caption, not --text-caption--line-height), each colour with its OKLab
  const namespaces = new Map();
  const named = (ns) => {
    if (!namespaces.has(ns))
      namespaces.set(
        ns,
        [...tokens]
          .filter(([k]) => k.startsWith(`--${ns}-`) && !k.slice(ns.length + 3).includes("--"))
          .map(([k, v]) => [k, v, ns === "color" ? oklab(v) : null]),
      );
    return namespaces.get(ns);
  };

  /** What to write instead of an arbitrary value: { cls, token, exact, fix, note }, `exact` when it gives the same
   *  value (`fix` when it is the same CSS too), else the closest; {} when nothing is close; null when the scripts
   *  don't judge this kind of value (`grid-cols-[1fr_2fr]`) */
  function suggestion(root, value, hint) {
    // Tailwind 4's shorthand for a variable
    const variable = value.match(/^var\((--[\w-]+)\)$/);
    if (variable) return { cls: `${root}-(${hint ? `${hint}:` : ""}${variable[1]})`, exact: true, fix: true };
    // A var() with a fallback already reads a token; a font family isn't a step
    if (/^var\(/.test(value) || (root === "font" && !/^\d+$/.test(value))) return null;
    for (const [re, valueRe, to] of BARE) {
      const m = re.test(root) && value.match(valueRe);
      const cls = m && to(root, m);
      if (m) return cls ? { cls, exact: true, fix: true } : null;
    }
    if (isColor(value)) {
      if (!COLOR.test(root)) return null;
      const colors = named("color");
      for (const [k, v] of colors)
        if (same(v, value)) return { cls: `${root}-${k.slice(8)}`, token: k, exact: true, fix: true };
      const lab = oklab(value);
      let best = null;
      for (const [k, , other] of colors) {
        if (!lab || !other) continue;
        const d = deltaE(lab, other);
        if (!best || d < best.d) best = { k, d };
      }
      if (!best) return {};
      // Under 0.5 it is the same colour, written another way: not the same CSS, so not fixed
      return { cls: `${root}-${best.k.slice(8)}`, token: best.k, exact: best.d < 0.5, note: `ΔE ${best.d.toFixed(1)}` };
    }
    let judged = false;
    let nearest = null;
    for (const [re, ns] of NAMED) {
      if (!re.test(root)) continue;
      judged = true;
      for (const [k, v] of named(ns)) {
        const cls = `${root}-${k.slice(ns.length + 3)}`;
        // A text size token may carry its own line height: same size, not the same CSS
        if (same(v, value))
          return { cls, token: k, exact: true, fix: ns !== "text" && ns !== "shadow" && sameUnit(v, value) };
        if (!isLength(v) || !isLength(value)) continue;
        const d = Math.abs(rem(v) - rem(value));
        if (!nearest || d < nearest.d) nearest = { cls, token: k, d };
      }
    }
    for (const [re, valueRe, to] of KEYWORDS) {
      const m = re.test(root) && value.match(valueRe);
      const word = m && to(m);
      // Not every root takes every keyword (`max-w-1/2` on an older Tailwind): the project's Tailwind decides, and
      // without it the class is suggested but not fixed
      const cls = word && `${root}-${word}`;
      if (cls && ds?.valid(withPrefix(cls)) !== false) return { cls, exact: true, fix: Boolean(ds) };
    }
    if (SPACING.test(root) && isLength(value)) {
      judged = true;
      for (const [k, v] of named("spacing"))
        if (same(v, value))
          return { cls: `${root}-${k.slice(10)}`, token: k, exact: true, fix: sameUnit(v, value) };
      const step = tokens.get("--spacing");
      if (step && isLength(step)) {
        const n = rem(value) / rem(step);
        // Tailwind 4 takes any multiple of 0.25 of the step (`p-3`, `p-1.5`)
        if (isWhole(n * 4))
          return {
            cls: `${root}-${Math.round(n * 4) / 4}`,
            token: "--spacing",
            exact: true,
            fix: sameUnit(step, value),
          };
      }
    }
    if (!judged) return null;
    return nearest ? { cls: nearest.cls, token: nearest.token } : {};
  }
  // An arbitrary container or breakpoint variant (`@[250px]:`, `max-[48rem]:`) against the theme's sizes: the class
  // with the nearest named variant, its token, and whether it gives the same width; null for any other value (`em`)
  function sizeVariant(token) {
    const { variants } = splitVariants(token);
    const m = variants.match(/(^|:)(@min-|@max-|@|min-|max-)\[([^\]]+)\]:/);
    if (!m || !isLength(m[3])) return null;
    const [ns, lead] = LEADS[m[2]];
    let best = null;
    for (const [k, v] of named(ns)) {
      if (!isLength(v)) continue;
      const d = Math.abs(rem(v) - rem(m[3]));
      if (!best || d < best.d) best = { name: `${lead}${k.slice(ns.length + 3)}`, token: k, d };
    }
    if (!best) return null;
    const cls = `${token.slice(0, m.index + m[1].length)}${best.name}:${token.slice(m.index + m[0].length)}`;
    return { variant: `${m[2]}[${m[3]}]`, value: m[3], cls, token: best.token, exact: best.d < 1e-6 };
  }
  // Tailwind's canonical spelling of a class (4.1.15+), null when it is already canonical or Tailwind can't say
  const canonicals = new Map();
  const canonical = (token) => {
    if (!ds?.canonicalizeCandidates) return null;
    if (!canonicals.has(token)) {
      let out = null;
      try {
        // No `rem` option: with it Tailwind would read 16px as 1rem, and the fix would change the CSS
        out = ds.canonicalizeCandidates([token])[0];
      } catch {} // a candidate Tailwind can't parse has no canonical form
      canonicals.set(token, out && out !== token ? out : null);
    }
    return canonicals.get(token);
  };
  // The same arbitrary value comes back across files: judge it once
  const suggestions = new Map();
  const suggest = ({ root, value, hint }) => {
    const key = `${root}|${value}|${hint}`;
    if (!suggestions.has(key)) suggestions.set(key, suggestion(root, value, hint));
    return suggestions.get(key);
  };

  // Custom utilities: what each one sets, from the compiled CSS or, when no markup uses it, from its source
  const utilityProps = new Map();
  const bodies = new Set(); // the @apply lists inside the utilities themselves, split like classLists splits them
  for (const [name, node] of utilities) {
    const applies = node.nodes.filter((child) => child.type === "atrule" && child.name === "apply");
    const applied = applies.map((child) => child.params.trim().split(/\s+/));
    applied.forEach((list) => bodies.add(list.join(" ")));
    const compiled = classes.get(withPrefix(name));
    if (compiled?.size) {
      utilityProps.set(name, compiled);
      continue;
    }
    const ctxs = new Map([[BASE, declarations(node.nodes)]]);
    // `@apply` takes the names as the markup writes them (`tw:rounded` in a prefixed project)
    for (const c of applied.flat())
      for (const [ctx, props] of classes.get(c) ?? []) {
        if (!ctxs.has(ctx)) ctxs.set(ctx, new Map());
        props.forEach((d, p) => ctxs.get(ctx).set(p, d));
      }
    if ([...ctxs.values()].some((props) => props.size)) utilityProps.set(name, ctxs);
  }

  // A list spells out a utility when its classes give every property of it, under every condition, the same value,
  // with two classes at least
  function spelledOut(list, utility) {
    const used = new Set();
    for (const [ctx, props] of utilityProps.get(utility))
      for (const [p, decl] of props) {
        const giver = list.find((c) => {
          const d = classes.get(c)?.get(ctx)?.get(p);
          return d && d.value === decl.value && d.important === decl.important;
        });
        if (!giver) return null;
        used.add(giver);
      }
    return used.size >= 2 ? [...used] : null;
  }

  // The project's grey: the one its stylesheets define, else the one most of its grey classes use
  const greyOf = (token) => {
    const { variants, bare, bang } = splitVariants(token);
    const m = bare.match(/^(-?([a-z-]+?))-(slate|gray|zinc|neutral|stone)-(\d+)(\/.+)?$/);
    return m && COLOR.test(m[2]) ? { variants, root: m[1], family: m[3], step: m[4], mod: m[5] ?? "", bang } : null;
  };
  const ownGreys = new Set(
    [...defined.keys()].flatMap((k) => k.match(/^--color-(slate|gray|zinc|neutral|stone)-/)?.slice(1) ?? []),
  );
  let house = ownGreys.size === 1 ? [...ownGreys][0] : null;
  if (!ownGreys.size) {
    const uses = new Map();
    for (const t of classLists(cfg).flatMap((l) => l.lists.flat())) {
      const g = greyOf(t);
      if (g) uses.set(g.family, (uses.get(g.family) ?? 0) + 1);
    }
    const total = [...uses.values()].reduce((x, y) => x + y, 0);
    const [top] = [...uses].sort((x, y) => y[1] - x[1]);
    if (top && top[1] < total && top[1] * 4 >= total * 3) house = top[0];
  }

  // What a class sets, under any condition
  const propsOf = (c) => new Set([...(classes.get(c)?.values() ?? [])].flatMap((props) => [...props.keys()]));
  for (const { file, lists, kind, lineOf, offsetOf } of classLists(cfg)) {
    if (kind === "string") continue;
    for (const list of lists) {
      for (const token of list) {
        if (!classes.has(token)) continue; // a dead class is dead-classes.mjs's
        const a = arbitrary(token);
        const s = a && suggest(a);
        if (s) {
          const cls = s.cls && `${a.variants}${a.neg}${s.cls}${a.bang}`;
          const why = [s.token && `${s.token}: ${tokens.get(s.token)}`, s.note].filter(Boolean).join(", ");
          const paren = why ? ` (${why})` : "";
          const text = s.exact
            ? `use ${cls}${paren}`
            : `no theme token for ${a.value}${cls ? `; nearest ${cls}${paren}` : ""}`;
          const fix = s.fix ? { at: offsetOf(token), from: token, to: cls } : undefined;
          const finding = { class: token, suggestion: cls ?? null, exact: Boolean(s.exact), token: s.token ?? null, fix };
          report.add({ file, line: lineOf(token), ...finding }, `${token}  ${text}`, token);
          continue;
        }
        const old = outdated(token, ds);
        if (old) {
          const fix = { at: offsetOf(token), from: token, to: old.to };
          const finding = { class: token, suggestion: old.to, exact: true, token: null, fix };
          report.add({ file, line: lineOf(token), ...finding }, `${token}  ${old.why}: use ${old.to}`, token);
          continue;
        }
        const canon = canonical(token);
        if (canon) {
          // Tailwind only rewrites a class to one that gives the same CSS
          const fix = { at: offsetOf(token), from: token, to: canon };
          const finding = { class: token, suggestion: canon, exact: true, token: null, fix };
          report.add({ file, line: lineOf(token), ...finding }, `${token}  canonical form: use ${canon}`, token);
          continue;
        }
        // Not fixed: px and rem widths match only at the browser's default font size. A same-rem value Tailwind
        // already gives as its canonical form, above
        const size = sizeVariant(token);
        if (size) {
          const why = `${size.token}: ${tokens.get(size.token)}`;
          const text = size.exact
            ? `use ${size.cls} (${why})`
            : `no theme token for ${size.value} in ${size.variant}; nearest ${size.cls} (${why})`;
          const finding = { class: token, suggestion: size.cls, exact: size.exact, token: size.token };
          report.add({ file, line: lineOf(token), ...finding }, `${token}  ${text}`, token);
          continue;
        }
        const grey = house && greyOf(token);
        if (grey && grey.family !== house) {
          // Not fixed: another grey is another colour
          const to = tokens.has(`--color-${house}-${grey.step}`)
            ? `${grey.variants}${grey.root}-${house}-${grey.step}${grey.mod}${grey.bang}`
            : null;
          const finding = { class: token, suggestion: to, exact: false, token: null };
          const text = `${token}  Tailwind's ${grey.family} beside the project's ${house}${to ? `: use ${to}?` : ""}`;
          report.add({ file, line: lineOf(token), ...finding }, text, token);
          continue;
        }
        if (!cfg.fromV3) continue;
        const { variants, bare, bang } = splitVariants(token);
        for (const [re, to] of V3_LOOK) {
          const m = bare.match(re);
          if (!m) continue;
          const look = `${variants}${to(m)}${bang}`;
          const finding = { class: token, suggestion: look, exact: false, token: null };
          const text = `${token}  Tailwind 3 name, other CSS in 4: v3's look is ${look}`;
          report.add({ file, line: lineOf(token), ...finding }, text, token);
          break;
        }
      }
      for (const [from, to] of collapsible(list)) {
        // Tailwind may lack the class: `w-md h-md` has no `size-md`
        if (ds && !ds.valid(to)) continue;
        // Fixed only with Tailwind's word for it, in a list with no template branches (the classes may sit in
        // different ones), and when no other class on the element sets one of the properties: the swap could change
        // which of them wins
        const own = new Set(from.flatMap((c) => [...propsOf(c)]));
        const alone = list.every((c) => from.includes(c) || ![...propsOf(c)].some((p) => own.has(p)));
        // The first class becomes the short one, the others go
        const edits = from.map((c, k) => ({ at: offsetOf(c), from: c, to: k ? "" : to }));
        const fix = ds && alone ? edits : undefined;
        report.add({ file, line: lineOf(from[0]), classes: from, suggestion: to, fix }, `${from.join(" ")}  use ${to}`);
      }
      if (kind === "apply" && bodies.has(list.join(" "))) continue;
      for (const utility of utilityProps.keys()) {
        const name = withPrefix(utility);
        if (list.includes(name)) continue;
        const used = spelledOut(list, utility);
        if (used)
          report.add(
            { file, line: lineOf(used[0]), classes: used, utility: name },
            `${used.join(" ")}  repeat @utility ${name}`,
          );
      }
    }
  }

  unusedDefinitions(cfg, report, { classes, defined, tokens, named, withPrefix });
  return report;
}

// The project's own utilities and tokens that nothing uses. Tailwind writes a utility only when a source uses it, and
// a theme variable only when a class or a `var()` reads it. A token also counts as read by a `var(--x)` in a
// stylesheet outside the build, by any `--x` a template or a script names (`style="…"`, `setProperty("--x")`), and
// by a class of its own name under any variant or modifier: some utilities write the value in full, never the
// variable (`md:shadow-flat` for `--shadow-flat`)
function unusedDefinitions(cfg, report, { classes, defined, tokens, named, withPrefix }) {
  const { prefix } = cfg;
  const written = new Set(classLists(cfg).flatMap((l) => l.lists.flat().map((t) => splitVariants(t).bare)));
  const varsRead = new Set();
  for (const text of [cfg.cssText, ...stylesheets(cfg).map(readSource)]) {
    for (const m of text.matchAll(/var\(\s*(--[\w-]+)/g)) varsRead.add(m[1]);
    // An `@apply` in any stylesheet uses a utility, outside --include too (`assets/main.css`)
    for (const m of text.matchAll(/@apply\s+([^;]+);/g))
      for (const t of m[1].trim().split(/\s+/)) written.add(splitVariants(t).bare);
  }
  for (const f of allSources(cfg))
    if (!f.endsWith(".css")) for (const [name] of readSource(f).matchAll(/--[\w-]+/g)) varsRead.add(name);
  const classNames = new Set(
    [...written, ...[...classes.keys()].map((c) => splitVariants(c).bare)].map((c) => c.split("/")[0]),
  );
  for (const [name, file] of defined) {
    const rel = path.relative(cfg.root, file);
    const src = readSource(file);
    if (name.startsWith("@")) {
      const utility = name.slice(1);
      if (classes.has(withPrefix(utility)) || written.has(utility)) continue;
      const line = lineIndex(src)(src.search(new RegExp(String.raw`@utility\s+${escapeRe(utility)}\s*\{`)));
      report.add({ file: rel, line, utility: withPrefix(utility), unused: true }, `@utility ${utility}  never used`);
      continue;
    }
    // Breakpoints and containers are read as values (`@media (width >= 48rem)`), not as variables; a line-height
    // token (`--text-caption--line-height`) goes with its size
    if (/^--(breakpoint|container)-|^--[\w-]+--|\*$/.test(name) || tokens.get(name) === "initial") continue;
    if (varsRead.has(name) || (prefix && varsRead.has(name.replace(/^--/, `--${prefix}-`)))) continue;
    if (classNames.has(name.slice(2))) continue;
    const line = lineIndex(src)(src.search(new RegExp(String.raw`${escapeRe(name)}\s*:`)));
    // Another of the project's tokens in its namespace with the same value (`--color-blue-800` = `--color-blue`): keep
    // it to complete a scale, or drop it. Not a Tailwind default: `--color-*: initial` may have removed it
    const twin = named(name.slice(2).split("-")[0]).find(
      ([k, v]) => k !== name && defined.has(k) && same(v, tokens.get(name)),
    )?.[0];
    report.add(
      { file: rel, line, token: name, unused: true, sameAs: twin ?? null },
      `${name}  theme token never used${twin ? `, same value as ${twin}` : ""}`,
    );
  }
}

if (isMain(import.meta.url)) {
  const cfg = loadConfig();
  finish(cfg, [await check(cfg)]);
}
