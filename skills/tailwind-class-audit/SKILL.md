---
name: tailwind-class-audit
description: >-
  Audit and polish a Tailwind CSS 4 project's classes against the compiled CSS and the project's own design system:
  dead classes, classes another class, stylesheet or attribute cancels, off-system values (colours, sizes, radii,
  timings, shadows), class lists that repeat an @utility, state written as template conditionals. Use when cleaning
  up, polishing, refactoring or reviewing Tailwind markup and CSS, or when asked for unused, redundant or
  conflicting classes.
---

# Tailwind class audit

Make every class on an element earn its place: it generates CSS, it wins where it applies, it says something no other
class, stylesheet or attribute already says, and its value is one of the project's steps.

`<skill>` is this folder. The scripts need Node 20+ and nothing else. Tailwind 4 only: they read its compiled output
(nested rules, `@property` plumbing, `prefix:` syntax).

## House rules

1. **The project's rules win.** Read its design rules first (`AGENTS.md`, `CLAUDE.md`, `DESIGN.md`, a style guide,
   the `@theme` and `@utility` blocks of its entry CSS). They decide which values are steps; this skill only finds
   where the markup drifts from them.
2. **Read before removing.** A class can be a hook: grep its name in the scripts, tests and stylesheets before
   deleting it (a JS `classList.contains("opacity-0")`, an end-to-end test asserting a class).
3. **Same look, unless it was a bug.** A cleanup leaves the page as it was. When a finding shows the page is wrong
   (a class that never generated, a winner nobody meant), report it and fix it as a bug, apart from the cleanup.
4. **Fix the root once.** A value repeated across files goes to its `@utility` or `@theme` token, not to per-file
   patches.

## 1. Scope

Pick one and write it down: the current diff (`git diff --name-only <base>...HEAD` plus the working tree), named
files, or the whole project, minus the areas the user leaves out (pass them to `--exclude`). Every later step runs on
that scope.

## 2. Build and run the checkers

Build the CSS with the project's own command, or straight from its entry file:

```sh
npx @tailwindcss/cli -i <entry.css> -o /tmp/tw-audit.css
node <skill>/scripts/audit.mjs --css /tmp/tw-audit.css   # the three checks below, in one pass
```

Each check also runs on its own: `dead-classes.mjs` (classes that do nothing: unknown, typos, stale build, no
effect), `conflicts.mjs` (same property, same condition, one element; a class written twice), `design-system.mjs`
(arbitrary values, Tailwind 3 syntax, classes one shorter class gives, lists that repeat an `@utility`, a custom
`@utility` or `@theme` token nothing uses).

Flags (or a `tailwind-audit.config.json` in the project root with the same keys): `--css`, `--prefix <p|none>`
(detected from the CSS by default), `--include src,app` (folders or files; default: the usual source folders that
exist), `--exclude legacy/,generated` (substrings of the path), `--root`, `--changed <base>` (only files changed since the base: use it
when the scope is the diff), `--input <entry.css>` (found by default: with the project's `@tailwindcss/node`,
Tailwind itself says which classes exist), `--fix` (applies the safe fixes: a repeated class, an arbitrary value a
step gives exactly, Tailwind 3 syntax, one shorter class; not in a list with a template expression or a branch tag; review the diff), `--from-v3` (a project migrated from
Tailwind 3: also the names that compile to something else in 4), `--json`, `--format github` (annotations for CI). `--include` must cover every folder that holds
templates; every `.css` file under the root counts as defining classes wherever it lives. Keep only the output lines
inside the scope. Exit code 1 means findings, not a crash; 2 is a usage error.

Done when: the checks ran on a fresh build and their output for the scope is in hand.

## 3. Triage every finding

Each line ends in one verdict, fixed or kept with a reason. `references/checks.md` sections A, B, E and F list the
verdicts that recur (toggled classes, deliberate overrides, partial overrides, values kept on purpose).

Done when: no checker line in scope is left without a verdict.

## 4. Apply the manual checks

The checkers only compare classes with classes and with the theme. Walk `references/checks.md` sections C to I over
every file in scope: cancelled by a stylesheet or an attribute, theme values the rules retire, lists that repeat part
of an `@utility`, state in template conditionals, `prose`, doubled lines, resting shadows.

Done when: every section has been applied to every file in scope.

## 5. Fix and verify

1. Edit, rebuild.
2. List the classes the build adds and removes, and justify each added one (prefix `tw` shown; drop `tw\\:` for
   none): `diff <(grep -oE '^\s*\.tw\\:[^ {,]+' /tmp/tw-before.css | sort -u) <(grep -oE '^\s*\.tw\\:[^ {,]+' /tmp/tw-audit.css | sort -u)`,
   with `/tmp/tw-before.css` built before the first edit.
3. Rerun `audit.mjs`: the scope's fixed lines are gone, no new line appeared.
4. A test that asserted a removed class asserts the behaviour instead (the attribute or state that drives it).
5. A lesson the next session needs goes into the project's agent instructions (`AGENTS.md` or `CLAUDE.md`).

## 6. Report

Per file: what was removed or replaced, and why (one line each). Then the findings kept, with their reason, and the
bugs found on the way. Say what was not checked (a browser check, the test suite).
