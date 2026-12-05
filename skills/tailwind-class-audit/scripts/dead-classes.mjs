#!/usr/bin/env node
// Classes that do nothing:
// - a Tailwind class the build doesn't know (`bg-gray-1000`, `font-xl`, a typo in a variant), with the class one edit
//   away when there is one (`itmes-center`: did you mean `items-center`), or its Tailwind 4 form (`bg-opacity-50`);
// - with a prefix, a Tailwind class written without it;
// - a valid class missing from the build (a stale build, a file outside `@source`);
// - a class that needs another one on the same element to show (`items-center` with no `flex` or `grid`,
//   `duration-300` with no `transition`, a border, ring or shadow colour with no width).
// With the project's own `@tailwindcss/node` (any Tailwind 4 setup installs it) and its entry CSS, Tailwind itself says
// which classes exist; without them, only the compiled CSS is read.
// Usage: node dead-classes.mjs [--css <compiled.css>] [--input <entry.css>] [--prefix <p|none>] [--include a,b]
//                              [--exclude a,b] [--root <dir>] [--changed <base>] [--json]
import path from "node:path";
import { pathToFileURL } from "node:url";
import { finish, isMain, loadConfig, reporter, resolveFromProject } from "./config.mjs";
import {
  loadIndex, classLists, sourceFiles, readSource, cssClassNames, cssOf, splitVariants, stylesheets, tagStyles,
} from "./css-index.mjs";

// Without a prefix only what looks like Tailwind is judged: a variant, an arbitrary value, or a utility root
const ROOTS = new RegExp(
  String.raw`^-?(p[xytrblse]?|m[xytrblse]?|w|h|size|min-[wh]|max-[wh]|inset(-[xy])?|top|right|bottom|left|gap(-[xy])?|` +
    String.raw`space-[xy]|text|font|leading|tracking|bg|from|via|to|border(-[xytrbl])?|rounded(-[a-z]+)?|ring|outline|` +
    String.raw`shadow|opacity|z|order|col|row|grid-(cols|rows)|flex|basis|grow|shrink|items|justify|content|self|place|` +
    String.raw`overflow|object|decoration|underline-offset|line-clamp|duration|delay|ease|translate(-[xy])?|scale(-[xy])?|` +
    String.raw`rotate|fill|stroke|aspect|columns|cursor|select)-`,
);
const looksTailwind = (t) => t.includes(":") || t.includes("[") || ROOTS.test(t);

// `*-opacity-*`, which Tailwind 4 removed for the colour's `/50` modifier
const OPACITY = /^(bg|text|border|divide|ring|placeholder)-opacity-(\d+)$/;

// Classes that need another class on the same element: [the property they set, what they need, the verdict]
const NEEDS = [
  [
    new RegExp(
      String.raw`^(align-items|justify-content|justify-items|flex-direction|flex-wrap|grid-template-(columns|rows)|` +
        String.raw`grid-auto-flow|row-gap|column-gap)$`,
    ),
    (has) => has("display", /flex|grid/) || has("column-count"),
    "no effect: nothing makes it a flex or grid container",
  ],
  [/^transition-(duration|timing-function|delay)$/, (has) => has("transition-property"), "no effect: no transition-* class"],
  [/^border-\w+-color$/, (has) => has(/^border-\w+-width$/), "no effect: no border width"],
  [/^--tw-ring-color$/, (has) => has("--tw-ring-shadow"), "no effect: no ring width (ring, ring-2…)"],
  [/^--tw-inset-ring-color$/, (has) => has("--tw-inset-ring-shadow"), "no effect: no inset-ring width"],
  [/^--tw-shadow-color$/, (has) => has("--tw-shadow"), "no effect: no shadow size"],
  [
    /^--tw-ring-offset-(width|color)$/,
    (has) => has(/^--tw-(ring|inset-ring|shadow|inset-shadow)(-shadow)?$/),
    "no effect: no ring or shadow",
  ],
];

/** Insert, delete, replace one letter, or swap two neighbours; a digit is a step, not a typo (`gray-1000`) */
function oneEdit(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  let j = 0;
  while (j < n - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const [x, y] = [a.slice(i, a.length - j), b.slice(i, b.length - j)];
  if (/\d/.test(x + y)) return false;
  return x.length + y.length === 1 || (x.length === 1 && y.length === 1) || (x.length === 2 && x === y[1] + y[0]);
}

/** The word one edit away, found through the one-letter deletions both words share */
function speller(words) {
  let index;
  const deletions = (w) => [w, ...[...w].map((_, i) => w.slice(0, i) + w.slice(i + 1))];
  return (q) => {
    if (!index) {
      index = new Map();
      for (const w of words)
        for (const d of deletions(w)) {
          if (index.has(d)) index.get(d).push(w);
          else index.set(d, [w]);
        }
    }
    for (const d of deletions(q)) for (const w of index.get(d) ?? []) if (w !== q && oneEdit(q, w)) return w;
    return null;
  };
}

// Tailwind's own design system, from the project's install: it knows every class, not only the ones the build saw
async function designSystem(cfg) {
  const entry = cfg.input ?? stylesheets(cfg).find((f) => /@import\s+["']tailwindcss["']/.test(readSource(f)));
  const file = entry && resolveFromProject(cfg, "@tailwindcss/node");
  if (!file) return null;
  try {
    const node = await import(pathToFileURL(file).href);
    const load = node.__unstable__loadDesignSystem ?? node.default?.__unstable__loadDesignSystem;
    return await load(readSource(entry), { base: path.dirname(entry) });
  } catch (e) {
    if (cfg.input) console.error(`--input ${path.relative(cfg.root, entry)}: ${e.message.split("\n")[0]}`);
    return null;
  }
}

export async function check(cfg) {
  const classes = loadIndex(cfg);
  const { prefix } = cfg;
  const report = reporter(cfg, "dead-classes", "dead classes");
  const add = (file, line, token, verdict) =>
    report.add({ file, line, class: token, verdict }, `${token}  ${verdict}`, token);

  // Classes the project's other stylesheets define (its own components, a library's), and inline <style> blocks
  const ownClasses = cssClassNames(
    [...new Set([...sourceFiles(cfg, { withSkipped: true }), ...stylesheets(cfg)])]
      .map((file) => cssOf(file, readSource(file)))
      // Another Tailwind build (a committed assets/tailwind.css) defines every class it ever saw: it would hide them all
      .filter((css) => !/^(?:﻿|\s|@charset[^;]*;)*\/\*! tailwindcss/.test(css))
      .join("\n"),
  );

  const ds = await designSystem(cfg);
  const validity = new Map();
  const valid = (t) => {
    if (!validity.has(t)) validity.set(t, Boolean(ds?.candidatesToCss([t])[0]));
    return validity.get(t);
  };

  // The known utilities and variants, to name the one a typo meant
  const utilities = new Set([...classes.keys()].map((t) => splitVariants(t).bare));
  const variantSet = new Set(
    [...classes.keys()].flatMap((t) => splitVariants(t).variants.split(":").filter((v) => v && v !== prefix)),
  );
  for (const [name] of ds?.getClassList() ?? []) utilities.add(name);
  for (const v of ds?.getVariants() ?? []) {
    variantSet.add(v.name);
    for (const value of v.values ?? []) variantSet.add(`${v.name}-${value}`);
  }
  const spellUtility = speller(utilities);
  const spellVariant = speller(variantSet);

  /** `itmes-center` -> `items-center`, `hovr:flex` -> `hover:flex`; null when nothing is one edit away */
  function meant(t) {
    const { variants, base, bare, bang } = splitVariants(t);
    if (!utilities.has(bare)) {
      const fixed = /^-?[a-z][a-z0-9./-]*$/.test(bare) && spellUtility(bare);
      return fixed ? `${variants}${fixed}${bang}` : null;
    }
    let changed = false;
    const parts = variants.split(":").map((v) => {
      if (!/^[a-z][a-z-]*$/.test(v) || v === prefix || variantSet.has(v)) return v;
      const fixed = spellVariant(v);
      changed ||= Boolean(fixed);
      return fixed || v;
    });
    return changed ? `${parts.join(":")}${base}` : null;
  }

  /** Why a token the build doesn't have generates nothing; null when it may be a class of the project's own */
  function notGenerated(t, judged) {
    if (valid(t)) return "valid, but not in the build: rebuild, or add its file to @source";
    const { variants, base } = splitVariants(t);
    const opacity = base.match(OPACITY);
    if (opacity) return `Tailwind 3 class: use ${variants}${opacity[1]}-<color>/${opacity[2]}`;
    const typo = meant(t);
    if (typo) return `not generated: did you mean ${typo}?`;
    return judged ? "not generated" : null;
  }

  // A named group or peer (`group/card`) that no variant reads (`group-hover/card:…`, in markup or `@apply`) is a
  // leftover
  const lists = classLists(cfg);
  const namesRead = new Set();
  for (const name of [...classes.keys(), ...lists.flatMap((l) => l.lists.flat())])
    if (name.includes("/")) for (const m of name.matchAll(/(?:group|peer)-[^/\s]*\/([\w-]+):/g)) namesRead.add(m[1]);

  for (const { file, lists: variants, kind, lineOf } of lists) {
    // An applied utility has no class of its own, and Tailwind fails the build on an unknown one
    if (kind === "apply") continue;
    for (const t of new Set(variants.flat())) {
      if (/^[^a-z!\-[@*]/i.test(t) || /[<>{}()"'`=]/.test(t.replace(/\[.*\]|\(.*\)/g, ""))) continue; // not a class
      if (t.endsWith(":")) continue; // a comment naming a family of variants
      const marker = t.replace(prefix ? `${prefix}:` : "", "").match(/^(group|peer)(?:\/([\w-]+))?$/);
      if (marker && (!prefix || t.startsWith(`${prefix}:`))) {
        if (marker[2] && !namesRead.has(marker[2]))
          add(file, lineOf(t), t, `no ${marker[1]}-*/${marker[2]}: variant reads it`);
        continue;
      }
      let verdict = null;
      if (prefix) {
        if (t.startsWith(`${prefix}:`)) verdict = classes.has(t) ? null : notGenerated(t, true);
        // Unprefixed, it applies nothing unless another stylesheet defines it
        else if ((classes.has(`${prefix}:${t}`) || valid(`${prefix}:${t}`) || looksTailwind(t)) && !ownClasses.has(t))
          verdict = `missing prefix: ${prefix}:${t}`;
      } else if (!classes.has(t) && !ownClasses.has(t))
        // A word outside the utility roots may be the project's own hook (`js-toggle`): judged only when it is a typo
        // of a utility, and only with a dash (`itmes-center`), so plain words (`content`, `active`) stay out
        verdict = looksTailwind(t) ? notGenerated(t, true) : t.includes("-") ? notGenerated(t, false) : null;
      if (verdict) add(file, lineOf(t), t, verdict);
    }
  }

  // The NEEDS rules each class triggers, worked out once per class
  const triggers = new Map();
  const triggered = (c) => {
    if (!triggers.has(c)) {
      // Only the rules that style the class alone (`| &`, in any media query): not `[data-x].hidden`, nor
      // `.group:hover .rte a` or `divide-*` styling other elements
      const props = [...classes.get(c)].filter(([ctx]) => ctx.endsWith("| &")).flatMap(([, p]) => [...p.keys()]);
      triggers.set(c, NEEDS.filter(([re]) => props.some((p) => re.test(p))));
    }
    return triggers.get(c);
  };
  const tags = tagStyles(cfg);
  for (const { file, lists: variants, kind, lineOf, tag, styled, dynamic } of lists) {
    // Only a whole element's list, every class of it known: a stylesheet class, an inline style or an expression may
    // give what seems missing
    if (kind !== "markup" || dynamic || styled) continue;
    for (const list of variants) {
      if (!list.every((c) => classes.has(c)) || !list.some((c) => triggered(c).length)) continue;
      // What the classes set, plus what the base layer gives the tag (`hr` has a top border)
      const decls = [
        ...list.flatMap((c) => [...classes.get(c).values()].flatMap((props) => [...props])),
        ...(tags.get(tag) ?? []),
      ];
      const has = (prop, value = /./) =>
        decls.some(([p, d]) => (typeof prop === "string" ? p === prop : prop.test(p)) && value.test(d.value));
      for (const c of list)
        for (const [, met, verdict] of triggered(c)) if (!met(has)) add(file, lineOf(c), c, verdict);
    }
  }
  return report;
}

if (isMain(import.meta.url)) {
  const cfg = loadConfig();
  finish(cfg, [await check(cfg)]);
}
