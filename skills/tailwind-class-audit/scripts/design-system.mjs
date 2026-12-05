#!/usr/bin/env node
// Classes that step outside the project's design system:
// - an arbitrary value (`text-[13px]`, `p-[12px]`, `bg-[#ff5500]`) where a theme token gives the same value, or
//   where no token does (an off-system size or colour to bring back to a step);
//   the nearest token is named (colours compared in OKLab, so a hex value finds an `oklch()` token);
// - an arbitrary value Tailwind 4 writes bare (`z-[50]` is `z-50`, `bg-[var(--brand)]` is `bg-(--brand)`), and other
//   Tailwind 3 syntax (`!p-2` is `p-2!`, `flex-shrink-0` is `shrink-0`);
// - classes one shorter class gives (`w-4 h-4` is `size-4`, `pt-2 pb-2` is `py-2`);
// - a class list that spells out a custom `@utility` (`rounded border bg-white` when `@utility field` holds them).
// `--fix` swaps the values a step gives exactly, and the Tailwind 3 syntax; not a `text-*` size (its token may carry a
// line height) nor a shadow.
// Theme tokens come from the `@theme` blocks of every stylesheet under the root, Tailwind's default theme when
// node_modules has it, and the compiled CSS.
// Usage: node design-system.mjs [--css <compiled.css>] [--prefix <p|none>] [--include a,b] [--exclude a,b]
//                               [--root <dir>] [--changed <base>] [--json]
import { finish, isMain, loadConfig, reporter, resolveFromProject } from "./config.mjs";
import {
  BASE, loadIndex, classLists, readSource, splitVariants, stylesheets, compiledCss, declarations,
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
const isColor = (v) => /^(#[0-9a-f]{3,8}|(rgb|hsl|oklch|oklab|lab|lch)a?\(|color\()/i.test(v);
const isLength = (v) => /^-?(\d*\.)?\d+(px|rem)$|^0$/.test(v);
const rem = (v) => (v === "0" ? 0 : v.endsWith("rem") ? parseFloat(v) : parseFloat(v) / 16);
const normalize = (v) => {
  v = v.trim().toLowerCase().replace(/\s+/g, " ");
  const short = v.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  return short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : v;
};
const same = (a, b) =>
  isLength(a) && isLength(b) ? Math.abs(rem(a) - rem(b)) < 1e-6 : normalize(a) === normalize(b);

/** A colour as OKLab [L, a, b], or null for a value this can't read (`var(…)`, `color-mix(…)`) */
function oklab(value) {
  const v = normalize(value);
  const fn = v.match(/^([a-z]+)\((.*)\)$/);
  const args = fn ? fn[2].split(/[\s,/]+/).filter(Boolean) : [];
  const num = (s, full = 1) => (s.endsWith("%") ? (parseFloat(s) / 100) * full : parseFloat(s));
  let rgb;
  const hex = v.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/);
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
// `0.5` and `50%` are both 50
const num100 = (v) => (v.endsWith("%") ? parseFloat(v) : parseFloat(v) * 100);
// A bare class takes whole numbers: `opacity-[0.333]` has none (null: not judged)
const whole = (root, n) => {
  const rounded = Math.round(n);
  return Math.abs(n - rounded) < 1e-9 ? `${root}-${rounded}` : null;
};

/** `tw:md:-mt-[12px]!` -> variants `tw:md:`, negative, root `mt`, value `12px`, type hint, important */
function arbitrary(token) {
  const { variants, bare, bang } = splitVariants(token);
  const m = bare.match(/^(-?)([a-z][a-z-]*?)-\[(?:([a-z-]+):)?([^\]]+)\]$/);
  if (!m) return null;
  // `m-[-4px]` is `-m-1`: the sign goes before the root, not into the step (`m--1` generates nothing)
  const value = m[4].replaceAll("_", " ");
  const flip = !m[1] && /^-[\d.]/.test(value);
  return { variants, neg: flip ? "-" : m[1], root: m[2], hint: m[3], value: flip ? value.slice(1) : value, bang };
}

// Tailwind 3 names Tailwind 4 still compiles, to the same CSS
const RENAMED = [
  [/^flex-(grow|shrink)(-\d+)?$/, (m) => `${m[1]}${m[2] ?? ""}`],
  [/^overflow-ellipsis$/, () => "text-ellipsis"],
  [/^decoration-(slice|clone)$/, (m) => `box-decoration-${m[1]}`],
];

/** Tailwind 3 syntax in a class the build generates: `!p-2` -> `p-2!`, `flex-shrink-0` -> `shrink-0` */
function tailwind3(token) {
  const { variants, base, bare, bang } = splitVariants(token);
  for (const [re, to] of RENAMED) {
    const m = bare.match(re);
    if (m) return `${variants}${to(m)}${bang}`;
  }
  return base.startsWith("!") ? `${variants}${bare}!` : null;
}

// Two classes one class gives, same variants, same value: [first, second, the one class]
const PAIRS = [
  ["w", "h", "size"], ["px", "py", "p"], ["pt", "pb", "py"], ["pl", "pr", "px"], ["ps", "pe", "px"],
  ["mx", "my", "m"], ["mt", "mb", "my"], ["ml", "mr", "mx"], ["ms", "me", "mx"], ["gap-x", "gap-y", "gap"],
  ["top", "bottom", "inset-y"], ["left", "right", "inset-x"], ["start", "end", "inset-x"],
  ["inset-x", "inset-y", "inset"], ["scale-x", "scale-y", "scale"], ["overflow-x", "overflow-y", "overflow"],
  ["overscroll-x", "overscroll-y", "overscroll"], ["border-t", "border-b", "border-y"],
  ["border-l", "border-r", "border-x"], ["border-x", "border-y", "border"], ["rounded-t", "rounded-b", "rounded"],
  ["rounded-l", "rounded-r", "rounded"], ["scroll-px", "scroll-py", "scroll-p"], ["scroll-mx", "scroll-my", "scroll-m"],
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

export function check(cfg) {
  const classes = loadIndex(cfg);
  const { prefix } = cfg;
  const report = reporter(cfg, "design-system", "design-system findings");
  const withPrefix = (name) => (prefix ? `${prefix}:${name}` : name);

  // Theme tokens and custom utilities: Tailwind's default theme, the compiled CSS, then the project's stylesheets
  const tokens = new Map(); // --text-caption -> 0.8125rem; later sources win
  const utilities = new Map(); // field -> its declarations and @apply classes, as written
  const read = (tree, isCompiled) =>
    walk(tree, (n) => {
      if (n.type === "decl" && n.prop.startsWith("--")) {
        const layer = n.parent?.parent;
        const inTheme = isCompiled
          ? layer?.type === "atrule" && layer.name === "layer" && layer.params === "theme"
          : n.parent?.type === "atrule" && n.parent.name === "theme";
        const name = prefix && isCompiled ? n.prop.replace(`--${prefix}-`, "--") : n.prop;
        if (inTheme) tokens.set(name, n.value);
      }
      // A functional utility (`tab-*`) has no single list to repeat
      if (!isCompiled && n.type === "atrule" && n.name === "utility" && !n.params.endsWith("-*"))
        utilities.set(n.params, n);
    });
  const defaults = resolveFromProject(cfg, "tailwindcss/theme.css");
  if (defaults) read(parseCss(readSource(defaults)), false);
  read(compiledCss(cfg), true);
  for (const f of stylesheets(cfg)) read(parseCss(readSource(f)), false);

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
        if (same(v, value)) return { cls, token: k, exact: true, fix: ns !== "text" && ns !== "shadow" };
        if (!isLength(v) || !isLength(value)) continue;
        const d = Math.abs(rem(v) - rem(value));
        if (!nearest || d < nearest.d) nearest = { cls, token: k, d };
      }
    }
    if (SPACING.test(root) && isLength(value)) {
      judged = true;
      for (const [k, v] of named("spacing"))
        if (same(v, value)) return { cls: `${root}-${k.slice(10)}`, token: k, exact: true, fix: true };
      const step = tokens.get("--spacing");
      if (step && isLength(step)) {
        const n = rem(value) / rem(step);
        // Tailwind 4 takes any multiple of 0.25 of the step (`p-3`, `p-1.5`)
        if (Math.abs(n * 4 - Math.round(n * 4)) < 1e-6)
          return { cls: `${root}-${Math.round(n * 4) / 4}`, token: "--spacing", exact: true, fix: true };
      }
    }
    if (!judged) return null;
    return nearest ? { cls: nearest.cls, token: nearest.token } : {};
  }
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
        const old = tailwind3(token);
        if (old) {
          const fix = { at: offsetOf(token), from: token, to: old };
          const finding = { class: token, suggestion: old, exact: true, token: null, fix };
          report.add({ file, line: lineOf(token), ...finding }, `${token}  Tailwind 3 syntax: use ${old}`, token);
        }
      }
      for (const [from, to] of collapsible(list))
        report.add({ file, line: lineOf(from[0]), classes: from, suggestion: to }, `${from.join(" ")}  use ${to}`);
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
  return report;
}

if (isMain(import.meta.url)) {
  const cfg = loadConfig();
  finish(cfg, [check(cfg)]);
}
