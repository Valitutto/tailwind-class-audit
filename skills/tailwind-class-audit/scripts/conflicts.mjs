#!/usr/bin/env node
// Classes on one element that set the same property under the same condition: one of them loses. An `!important`
// class with no condition (`p-2!`) also beats the other class under every condition on the same element (`hover:p-4`,
// not `placeholder:p-4` or `*:p-4`).
// Each line names the winner (the `!important` one, else the rule later in the compiled CSS) and says "same value"
// when both classes give the property the same value (one of them is redundant there).
// Each line also says when the loser is a partial override (`p-2 pr-3`: `p-2` still sets three sides), the override
// of a project `@utility` (`card items-center`), or a class a script toggles (`flex hidden` with
// `classList.toggle("hidden")`): usually deliberate, triage those last. A partial override that one class of the
// loser's kind says plainly (`p-2 px-5` is `py-2 px-5`) names that class, and `--fix` swaps it in. `toggled by` names
// the scripts that toggle the class, or with a prefix hold it in any string (`const closed = "tw:hidden"`, then
// `classList.add(closed)`), and also name the element outside a comment (the value of its id, ref or a data-*
// attribute, a data-* name); with none, `toggled by ?` lists every script that toggles the class. `set by a template
// branch`: the winner only comes with a `{% if %}`, the loser is always there (no script looked for). Tagged lines
// print after the rest; `known pattern` lines (a side made transparent, padding set again after `not-sr-only`, a
// shorthand with one side set again: `p-2 pr-3`) last.
// An `@apply` inside an `@utility` with a comment on its own line right above it, or above the `@utility`, is the
// utility's own, explained override: skipped. Not reported: a span with a start (`col-span-2
// col-start-3`), which only share where the span starts. Stderr counts the class attributes with template
// conditionals and lists each `file:line`, for the manual check G.
// Also: a class written twice in one list (`--fix` drops the copy), and `opacity-0` on an element Tab reaches with no
// `inert` (hidden to the eye only); not on a field its label shows (a custom radio), nor beside `invisible`, `hidden`,
// `sr-only` or a `hidden` attribute. On a field with no label it says "check": `inert` would take it off the keyboard.
// Usage: node conflicts.mjs [--css <compiled.css>] [--prefix <p|none>] [--include a,b] [--exclude a,b] [--root <dir>]
//                           [--changed <base>] [--fix] [--json] [--format github]
import path from "node:path";
import { finish, isMain, loadConfig, reporter } from "./config.mjs";
import {
  BASE, loadIndex, classLists, splitVariants, stylesheets, readSource, toggledClasses, tailwindDesignSystem,
  declarations, allSources, literals, withoutComments, SCRIPT, isBundle,
} from "./css-index.mjs";
import { parseCss, walk } from "./css-parse.mjs";

// What goes after a root to narrow it to sides or an axis (`p` -> `py`, `rounded` -> `rounded-tl`)
const SIDES = ["x", "y", "t", "r", "b", "l", "s", "e", "tl", "tr", "br", "bl", "ss", "se", "es", "ee"];
const SIDE = /(?<=.)-?(?:[tb][lr]|[se][se]|[xytrblse])$/;

// Whether the winner is the loser's root narrowed to a side or an axis (`p-2` and `pr-3`, `border` and `border-t-2`,
// `rounded-lg` and `rounded-t-none`)
const oneSide = (loser, winner) => {
  const [l, w] = [loser, winner].map((c) => splitVariants(c).bare.replace(/^-/, ""));
  const stems = [...l.matchAll(/-|$/g)].map(({ index }) => l.slice(0, index));
  return stems.some((st) =>
    SIDES.some((s) => [`${st}${s}`, `${st}-${s}`].some((n) => w === n || w.startsWith(`${n}-`))),
  );
};

// A condition that styles the element itself (`&:hover`, `&:where(.dark, .dark *)`), not a pseudo-element
// (`&::placeholder`) or another element (`:is(& > *)`, `& .foo`)
const sameElement = (ctx) => !/::|&[^\s,)]*[\s>+~]/.test(ctx.slice(ctx.indexOf("| ") + 2));

export async function check(cfg) {
  const classes = loadIndex(cfg);
  const ds = await tailwindDesignSystem(cfg);
  const report = reporter(cfg, "conflicts", "conflict findings");
  const toggled = toggledClasses(cfg);
  const pre = cfg.prefix ? `${cfg.prefix}:` : "";
  // A stylesheet without its comments; a string is kept whole: `content: "/*"` opens no comment
  const uncommented = (css) => css.replace(/(["'])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\//g, (m, q) => (q ? m : ""));
  // The project's own @utility names (not one in a comment): overriding one is often the point of the class next to it
  const own = new Set(
    stylesheets(cfg).flatMap((f) =>
      [...uncommented(readSource(f)).matchAll(/@utility\s+([^\s{]+)/g)].map((m) => m[1]),
    ),
  );
  // A functional utility (`tab-*`) owns every class of its stem (`tab-4`)
  const ownUtility = (c) => {
    const { bare } = splitVariants(c);
    if (own.has(bare)) return bare;
    // shortcut: a functional utility claims every class of its stem, core ones too (`text-*`); upgrade if a project
    // extends a core root
    return [...own].find((u) => u.endsWith("-*") && bare.startsWith(u.slice(0, -1))) ?? null;
  };
  // What a class sets with no variant, from Tailwind itself, else from the build; null when neither knows it
  const plain = new Map();
  const propsOf = (bare) => {
    if (plain.has(bare)) return plain.get(bare);
    let props = null;
    const css = ds?.candidatesToCss([pre + bare])[0];
    if (css) {
      const decls = [];
      walk(parseCss(css), (n) => n.type === "decl" && n.parent?.type === "rule" && decls.push(n));
      props = declarations(decls, (d) => d.prop.startsWith("--"));
    } else if (!ds && classes.get(pre + bare)?.size === 1) {
      const base = classes.get(pre + bare).get(BASE);
      props = base && new Map([...base].filter(([p]) => !p.startsWith("--")));
    }
    plain.set(bare, props);
    return props;
  };
  // One class that sets what the loser still sets, the same way (`p-2` beaten by `px-5`: `py-2`): the loser's name with
  // a side or axis put in (`p` -> `py`, `gap` -> `gap-y`) or swapped (`py` -> `pt`)
  const narrower = (loser, rest) => {
    const { variants, bare, bang } = splitVariants(loser);
    const own = propsOf(bare);
    if (!own) return null;
    const [, neg, body] = bare.match(/^(-?)(.*)$/);
    const cuts = [...body.matchAll(/-/g)].map((m) => m.index).concat(body.length);
    const names = new Set();
    for (const k of cuts) {
      const [stem, tail] = [body.slice(0, k), body.slice(k)];
      for (const st of new Set([stem, stem.replace(SIDE, "")]))
        for (const side of SIDES) for (const join of ["", "-"]) names.add(`${st}${join}${side}${tail}`);
    }
    names.delete(body);
    for (const name of names) {
      const props = propsOf(`${neg}${name}`);
      if (props?.size === rest.length && rest.every((p) => own.has(p) && props.get(p)?.value === own.get(p).value))
        return `${variants}${neg}${name}${bang}`;
    }
    return null;
  };
  // Whether a class sets one of these properties, under any condition
  const setsAny = (c, props) => [...(classes.get(c)?.values() ?? [])].some((p) => props.some((k) => p.has(k)));
  // Classes that take an element off the Tab order already, unless a variant sets back the property each one uses
  // (`hidden md:block`; `hidden md:absolute` still hides it)
  const away = new Map([[`${pre}hidden`, "display"], [`${pre}invisible`, "visibility"], [`${pre}sr-only`, "position"]]);
  const setBack = (list, prop) => list.some((c) => splitVariants(c).variants !== pre && setsAny(c, [prop]));
  const untabbable = (list) => list.some((c) => away.has(c) && !setBack(list, away.get(c)));

  // Class names each script holds in any string, a variable too (`const closed = "tw:hidden"`, then
  // `classList.add(closed)`): script -> names. Read on the first pair that needs it. Only with a prefix: unprefixed,
  // `style.overflow = "hidden"` would pass for a toggle of `hidden`
  let strings;
  const held = (names) => {
    if (!cfg.prefix) return [];
    strings ??= new Map(
      allSources(cfg)
        .filter((f) => SCRIPT.test(f) && !isBundle(f, readSource(f)))
        .map((f) => [path.relative(cfg.root, f), new Set(literals(readSource(f)).flatMap((l) => l.tokens))]),
    );
    return [...strings].filter(([, s]) => names.some((n) => s.has(n))).map(([f]) => f);
  };
  // A file's text as the hooks are looked for in it: a script without its comments
  const code = new Map();
  const codeOf = (f) => {
    if (!code.has(f)) {
      const text = readSource(path.join(cfg.root, f));
      code.set(f, SCRIPT.test(f) ? withoutComments(text) : text);
    }
    return code.get(f);
  };
  // Scripts that toggle a class, or hold it in a string, and also name the element outside a comment; every script
  // that toggles it when none does
  const toggledBy = (file, hooks, ...names) => {
    const all = [...new Set(names.flatMap((n) => [...(toggled.get(n) ?? [])]))];
    const holding = held(names);
    if (!all.length && !holding.length) return null;
    const found = [...new Set([...all, ...holding])].filter((f) => {
      const src = codeOf(f);
      return hooks.some((h) => {
        const hits = src.match(new RegExp(`(?<![\\w-])${h}(?![\\w-])`, "g"))?.length ?? 0;
        // In the element's own file one hit is the element itself
        return hits > (f === file ? 1 : 0);
      });
    });
    return { found, all };
  };

  // Findings tagged as likely deliberate, printed after the rest
  const later = [];
  const last = []; // known patterns, after every other tagged line
  // `file:line` of each class attribute with template branches, and their files, for the manual check G
  const branched = [];
  const branchedFiles = new Set();
  for (const entry of classLists(cfg)) {
    const { file, lists, kind, lineOf, offsetOf, utility, commented, focusable, inert, tag } = entry;
    if (entry.branched && (!cfg.changed || cfg.changed.has(file))) {
      branched.push(`${file}:${entry.line}`);
      branchedFiles.add(file);
    }
    if (kind === "string") continue; // a JS string is one toggle, not an element's whole list
    if (kind === "apply" && utility && commented) continue; // the utility's own override, its reason written above
    // A class only a template branch writes, unless every path through the branches holds it
    const inBranch = (c) => entry.inBranch?.has(c) && !(lists.length > 1 && lists.every((l) => l.includes(c)));
    for (const list of lists) {
      // Hidden to the eye only: Tab still lands on it. `inert:opacity-0` ties the look to the attribute. Not a field
      // its label shows (a custom radio), nor one already off the Tab order
      const hidden = list.find((c) => c === `${pre}opacity-0`);
      const reachable = focusable && !inert && !entry.labelled && !entry.hiddenAttr && !untabbable(list);
      if (hidden && reachable && !list.some((c) => /(^|:)(inert|focus(-visible|-within)?):/.test(c)))
        report.add(
          { file, line: lineOf(hidden), classes: [hidden] },
          /^(input|select|textarea)$/.test(tag ?? "")
            ? `${hidden}  check: a field hidden from the eye only; inert would take it off the keyboard too`
            : `${hidden}  hides a focusable element from the eye only: add inert (and ${pre}inert:opacity-0)`,
          `${hidden} inert`,
        );
      const seen = new Map(); // class -> copies so far, so each extra copy gets its own fix
      for (const t of list) {
        const nth = seen.get(t) ?? 0;
        seen.set(t, nth + 1);
        if (!nth) continue;
        // With template branches the copy may sit in another branch: offsetOf gives -1, so --fix leaves it to a reader
        const fix = { at: offsetOf(t, nth), from: t, to: "" };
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
              // Why the line may be deliberate: a loser that still sets other properties, a project @utility, a
              // class a script toggles
              const loser = winners.length === 1 ? (winners[0] === names[i] ? names[j] : names[i]) : null;
              const lost = loser && (loser === names[i] ? a : b);
              const rest = lost ? [...lost.keys()].filter((p) => !p.startsWith("--") && !shared.includes(p)) : [];
              const partial = rest.length > 0;
              // A span with a start (`col-span-2 col-start-3`): the start places it, the span keeps its end
              if (partial && shared.every((p) => /^grid-(column|row)-(start|end)$/.test(p))) continue;
              const utility = ownUtility(names[i]) ?? ownUtility(names[j]);
              // The winner comes and goes with a template branch, the loser is always there: no script to look for
              const branch = Boolean(loser && inBranch(winners[0]) && !inBranch(loser));
              const script = branch ? null : toggledBy(file, entry.hooks ?? [], names[i], names[j]);
              // The properties the loser keeps that no third class on the element sets
              const others = list.filter((c) => c !== names[i] && c !== names[j]);
              const kept = rest.filter((p) => !others.some((c) => setsAny(c, [p])));
              // Named only when it keeps them all: with `p-2 px-5 py-3` the loser keeps nothing, and the narrower class
              // could win or lose differently
              const lone = partial && kept.length === rest.length;
              const split = lone && classes.get(loser).size === 1 && narrower(loser, rest);
              const won = loser && (loser === names[i] ? b : a);
              // Overrides that are the point of the pair: a side made transparent (the spinner `border-gray-300
              // border-t-transparent`, a CSS triangle), padding or margin put back after `not-sr-only` zeroes it, a
              // shorthand with one side or axis set again that no single class says and that still keeps a property
              // (`p-2 pr-3`, `p-4 pt-0 pb-2` keeps padding-right; `p-2 px-5 py-3` keeps nothing)
              const known =
                partial &&
                (shared.every((p) => /^(transparent|#0000)$/.test(won.get(p).value))
                  ? "a side made transparent"
                  : splitVariants(loser).bare === "not-sr-only"
                    ? "set again after not-sr-only"
                    : kept.length && !split && oneSide(loser, winners[0]) && "one side set again");
              const why = [
                partial && `partial: ${loser} still sets more${split ? `, use ${split}` : ""}`,
                known && `known pattern: ${known}`,
                utility && `overrides @utility ${utility}`,
                branch && "set by a template branch",
                script &&
                  (script.found.length
                    ? `toggled by ${script.found.join(", ")}`
                    : script.all.length && `toggled by ? (class used in: ${script.all.join(", ")})`),
              ].filter(Boolean);
              // two winner names: each wins some of the properties
              const text =
                `${names[i]} × ${names[j]}  [${shared.join(", ")}]  wins: ${winners.join(" / ")}` +
                `${sameValue ? ", same value" : ""}${why.map((w) => `; ${w}`).join("")}` +
                `${when === BASE ? "" : `   when ${when}`}`;
              const finding = {
                file,
                line: lineOf(names[i]),
                classes: [names[i], names[j]],
                properties: shared,
                winners,
                sameValue,
                when: when === BASE ? null : when,
                partial,
                utility: utility ?? null,
                split: split || null,
                pattern: known || null,
                branch,
                toggledBy: script?.found.length ? script.found.join(", ") : null,
                toggledIn: script?.all.length ? script.all : null,
                fix: split ? { at: offsetOf(loser), from: loser, to: split } : undefined,
              };
              if (known) last.push([finding, text, `${names[i]} ${names[j]}`]);
              else if (why.length) later.push([finding, text, `${names[i]} ${names[j]}`]);
              else report.add(finding, text, `${names[i]} ${names[j]}`);
            }
    }
  }
  for (const args of [...later, ...last]) report.add(...args);
  if (branched.length)
    report.notes = [
      `${branched.length} class attributes with template conditionals in ${branchedFiles.size} files: ` +
        "state check G, by hand",
      ...branched.map((at) => `  ${at}`),
    ];
  return report;
}

if (isMain(import.meta.url)) {
  const cfg = loadConfig();
  finish(cfg, [await check(cfg)]);
}
