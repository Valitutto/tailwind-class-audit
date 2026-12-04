#!/usr/bin/env node
// Classes on one element that set the same property under the same condition: one of them loses.
// Usage: node conflicts.mjs [--css <compiled.css>] [--prefix <p|none>] [--include a,b] [--exclude a,b] [--root <dir>]
import { loadConfig } from "./config.mjs";
import { loadIndex, classLists } from "./css-index.mjs";

const cfg = loadConfig();
const classes = loadIndex(cfg);
const seen = new Set();

for (const { file, line, lists, kind } of classLists(cfg)) {
  if (kind === "string") continue; // a JS string is one toggle, not an element's whole list
  for (const list of lists) {
    const names = [...new Set(list.filter((c) => classes.has(c)))];
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++)
        for (const [ctx, a] of classes.get(names[i])) {
          const b = classes.get(names[j]).get(ctx);
          const shared = b && [...a].filter((p) => b.has(p));
          if (!shared?.length) continue;
          const key = `${file}:${line} ${names[i]} ${names[j]}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const where = ctx === "| &" ? "" : `   when ${ctx}`;
          console.log(`${file}:${line}  ${names[i]} × ${names[j]}  [${shared.join(", ")}]${where}`);
        }
  }
}
console.error(`${seen.size} pairs (prefix: ${cfg.prefix || "none"})`);
