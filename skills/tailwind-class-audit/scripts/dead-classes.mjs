#!/usr/bin/env node
// Classes that generate nothing: a Tailwind class the build doesn't know (`bg-gray-1000`, `font-xl`, a typo in a
// variant), and, with a prefix, a Tailwind class written without it.
// Usage: node dead-classes.mjs [--css <compiled.css>] [--prefix <p|none>] [--include a,b] [--exclude a,b] [--root <dir>]
import fs from "node:fs";
import { loadConfig } from "./config.mjs";
import { loadIndex, classLists, sourceFiles } from "./css-index.mjs";

const cfg = loadConfig();
const classes = loadIndex(cfg);
const { prefix } = cfg;

// Classes the project's other stylesheets define (its own components, a library's), and inline <style> blocks
const ownCss = [
  ...new Set([
    ...sourceFiles(cfg, { withSkipped: true }),
    // Every stylesheet under the root, wherever it lives (assets/, styles/…): only its class names, never scanned as markup
    ...sourceFiles({ ...cfg, include: [cfg.root], extensions: [".css"] }, { withSkipped: true }),
  ]),
]
  .map((f) => fs.readFileSync(f, "utf8"))
  // Another Tailwind build (a committed assets/tailwind.css) defines every class it ever saw: it would hide them all
  .filter((src) => !/^(?:\uFEFF|\s|@charset[^;]*;)*\/\*! tailwindcss/.test(src))
  .join("\n");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The stylesheet escapes what isn't a name character: `w-1/2` is written `.w-1\/2`
const ownClass = (name) =>
  new RegExp(`\\.${escapeRe(name.replace(/[^\w\-\u0080-\uffff]/g, "\\$&"))}(?![\\w-])`).test(ownCss);

// Without a prefix only what looks like Tailwind is judged: a variant, an arbitrary value, or a utility root
const ROOTS =
  /^-?(p[xytrblse]?|m[xytrblse]?|w|h|size|min-[wh]|max-[wh]|inset(-[xy])?|top|right|bottom|left|gap(-[xy])?|space-[xy]|text|font|leading|tracking|bg|from|via|to|border(-[xytrbl])?|rounded(-[a-z]+)?|ring|outline|shadow|opacity|z|order|col|row|grid-(cols|rows)|flex|basis|grow|shrink|items|justify|content|self|place|overflow|object|decoration|underline-offset|line-clamp|duration|delay|ease|translate(-[xy])?|scale(-[xy])?|rotate|fill|stroke|aspect|columns|cursor|select|z)-/;
const looksTailwind = (t) => t.includes(":") || t.includes("[") || ROOTS.test(t);

// A named group or peer (`group/card`) that no variant reads (`group-hover/card:…`, in markup or `@apply`) is a leftover
const lists = classLists(cfg);
const namesRead = new Set();
const readers = [...classes.keys(), ...lists.flatMap((l) => l.lists.flat())];
for (const name of readers) for (const m of name.matchAll(/(?:group|peer)-[^/\s]*\/([\w-]+):/g)) namesRead.add(m[1]);

const seen = new Set();
for (const { file, line, lists: variants, kind } of lists) {
  // An applied utility has no class of its own, and Tailwind fails the build on an unknown one
  if (kind === "apply") continue;
  for (const t of new Set(variants.flat())) {
    if (/^[^a-z!\-[@*]/i.test(t) || /[<>{}()"'`=]/.test(t.replace(/\[.*\]|\(.*\)/g, ""))) continue; // not a class
    if (t.endsWith(":")) continue; // a comment naming a family of variants
    const marker = t.replace(prefix ? `${prefix}:` : "", "").match(/^(group|peer)(?:\/([\w-]+))?$/);
    if (marker && (!prefix || t.startsWith(`${prefix}:`))) {
      if (marker[2] && !namesRead.has(marker[2])) report(file, line, t, `no ${marker[1]}-*/${marker[2]}: variant reads it`);
      continue;
    }
    let verdict = null;
    if (prefix) {
      if (t.startsWith(`${prefix}:`)) verdict = classes.has(t) ? null : "not generated";
      // Unprefixed, it applies nothing unless another stylesheet defines it
      else if ((classes.has(`${prefix}:${t}`) || looksTailwind(t)) && !ownClass(t))
        verdict = `missing prefix: ${prefix}:${t}`;
    } else if (looksTailwind(t) && !classes.has(t) && !ownClass(t)) verdict = "not generated";
    if (verdict) report(file, line, t, verdict);
  }
}

function report(file, line, token, verdict) {
  const key = `${file}:${line} ${token}`;
  if (seen.has(key)) return;
  seen.add(key);
  console.log(`${file}:${line}  ${token}  ${verdict}`);
}
console.error(`${seen.size} dead classes (prefix: ${prefix || "none"})`);
