#!/usr/bin/env node
// Classes on one element that set the same property under the same condition: one of them loses.
// Each line names the winner (the rule later in the compiled CSS) and says "same value" when both classes give the
// property the same value (one of them is redundant there).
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
          if (!b) continue;
          // A custom property both set to the same value is Tailwind composing (`from-*` and `to-*` both write
          // --tw-gradient-stops): nothing to lose. A different value (`from-white from-black`) still conflicts
          const shared = [...a.keys()].filter(
            (p) => b.has(p) && !(p.startsWith("--") && a.get(p).value === b.get(p).value),
          );
          if (!shared.length) continue;
          const key = `${file}:${line} ${names[i]} ${names[j]}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const winners = new Set(shared.map((p) => (b.get(p).order > a.get(p).order ? names[j] : names[i])));
          const same = shared.every((p) => a.get(p).value === b.get(p).value) ? ", same value" : "";
          const where = ctx === "| &" ? "" : `   when ${ctx}`;
          const wins = [...winners].join(" / "); // two names: each wins some of the properties
          console.log(`${file}:${line}  ${names[i]} × ${names[j]}  [${shared.join(", ")}]  wins: ${wins}${same}${where}`);
        }
  }
}
console.error(`${seen.size} pairs (prefix: ${cfg.prefix || "none"})`);
