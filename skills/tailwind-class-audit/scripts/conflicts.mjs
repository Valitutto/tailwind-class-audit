#!/usr/bin/env node
// Classes on one element that set the same property under the same condition: one of them loses. An `!important`
// class with no condition (`p-2!`) also beats the other class under every condition on the same element (`hover:p-4`,
// not `placeholder:p-4` or `*:p-4`).
// Each line names the winner (the `!important` one, else the rule later in the compiled CSS) and says "same value"
// when both classes give the property the same value (one of them is redundant there).
// Also: a class written twice in one list (`--fix` drops the copy).
// Usage: node conflicts.mjs [--css <compiled.css>] [--prefix <p|none>] [--include a,b] [--exclude a,b] [--root <dir>]
//                           [--changed <base>] [--fix] [--json] [--format github]
import { finish, isMain, loadConfig, reporter } from "./config.mjs";
import { BASE, loadIndex, classLists } from "./css-index.mjs";

// A condition that styles the element itself (`&:hover`, `&:where(.dark, .dark *)`), not a pseudo-element
// (`&::placeholder`) or another element (`:is(& > *)`, `& .foo`)
const sameElement = (ctx) => !/::|&[^\s,)]*[\s>+~]/.test(ctx.slice(ctx.indexOf("| ") + 2));

export function check(cfg) {
  const classes = loadIndex(cfg);
  const report = reporter(cfg, "conflicts", "pairs");

  for (const { file, lists, kind, lineOf, offsetOf } of classLists(cfg)) {
    if (kind === "string") continue; // a JS string is one toggle, not an element's whole list
    for (const list of lists) {
      const seen = new Map(); // class -> copies so far, so each extra copy gets its own fix
      for (const t of list) {
        const nth = seen.get(t) ?? 0;
        seen.set(t, nth + 1);
        if (!nth) continue;
        // With template branches the copy may sit in another branch: report it, leave the edit to a reader
        const fix = lists.length === 1 ? { at: offsetOf(t, nth), from: t, to: "" } : undefined;
        report.add({ file, line: lineOf(t, nth), classes: [t, t], repeated: true, fix }, `${t}  repeated`, `repeated ${t}`);
      }
      const names = [...new Set(list.filter((c) => classes.has(c)))];
      for (let i = 0; i < names.length; i++)
        for (let j = i + 1; j < names.length; j++)
          for (const [ctxA, a] of classes.get(names[i]))
            for (const [ctxB, b] of classes.get(names[j])) {
              if (ctxA !== ctxB) {
                // Across conditions only an `!important` class with none can win, and only on the same element
                const other = ctxA === BASE ? ctxB : ctxB === BASE ? ctxA : null;
                if (!other || !sameElement(other)) continue;
              }
              const shared = [...a.keys()].filter((p) => {
                if (!b.has(p)) return false;
                const [x, y] = [a.get(p), b.get(p)];
                if (ctxA !== ctxB) return (ctxA === BASE ? x : y).important && !(ctxA === BASE ? y : x).important;
                // A custom property both set to the same value is Tailwind composing (`from-*` and `to-*` both write
                // --tw-gradient-stops): nothing to lose. A different value (`from-white from-black`) still conflicts
                return !(p.startsWith("--") && x.value === y.value && x.important === y.important);
              });
              if (!shared.length) continue;
              const aWins = (p) => {
                const [x, y] = [a.get(p), b.get(p)];
                return x.important !== y.important ? x.important : x.order > y.order;
              };
              const winners = [...new Set(shared.map((p) => (aWins(p) ? names[i] : names[j])))];
              const sameValue = shared.every((p) => a.get(p).value === b.get(p).value);
              const when = ctxA === BASE ? ctxB : ctxA;
              // two winner names: each wins some of the properties
              const text =
                `${names[i]} × ${names[j]}  [${shared.join(", ")}]  wins: ${winners.join(" / ")}` +
                `${sameValue ? ", same value" : ""}${when === BASE ? "" : `   when ${when}`}`;
              const finding = {
                file,
                line: lineOf(names[i]),
                classes: [names[i], names[j]],
                properties: shared,
                winners,
                sameValue,
                when: when === BASE ? null : when,
              };
              report.add(finding, text, `${names[i]} ${names[j]}`);
            }
    }
  }
  return report;
}

if (isMain(import.meta.url)) {
  const cfg = loadConfig();
  finish(cfg, [check(cfg)]);
}
