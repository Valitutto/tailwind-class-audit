---
name: tailwind-class-audit
description: >-
  Audit and polish a Tailwind CSS 4 project's classes against the compiled CSS and the project's own design system:
  dead classes, classes another class, stylesheet or attribute cancels, off-system values (colours, sizes, radii,
  timings, shadows), class lists that repeat an @utility, state written as template conditionals (counted, judged by
  hand). Use when cleaning up, polishing, refactoring or reviewing Tailwind markup and CSS, or when asked for
  unused, redundant or conflicting classes.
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

Pick one and write it down: the current diff (`git diff --name-only <base>...HEAD` plus the working tree: staged,
unstaged and new files), named files, or the whole project, minus the areas the user leaves out (pass them to
`--exclude`). Every later step runs on that scope.

Write the scope's files to a list once and feed every later grep from it, never from an unquoted variable (not
every shell splits it into words). Temporary files go in a folder of their own (`TMP=$(mktemp -d)`, or the temporary
folder the environment gives):

```sh
{ git diff --name-only --diff-filter=d <base>...HEAD; git diff --name-only --diff-filter=d HEAD
  git ls-files --others --exclude-standard; } | sort -u > "$TMP/scope.txt"
xargs grep -nE '<pattern>' < "$TMP/scope.txt"
```

Also write down the folders that hold the project's templates, as an array: the greps in `references/checks.md`
read them as `"${DIRS[@]}"` (e.g. `DIRS=(src)`, or every top-level folder with markup when there is no `src`).

## 2. Build and run the checkers

Build the CSS with the project's own command, or straight from its entry file:

```sh
npx @tailwindcss/cli -i <entry.css> -o "$TMP/tw-before.css"
node <skill>/scripts/audit.mjs --css "$TMP/tw-before.css" > "$TMP/audit-before.txt"   # the three checks, in one pass
```

Each check also runs on its own:

- `dead-classes.mjs`: classes that do nothing (unknown, typos, stale build, no effect). A "no effect" line is a lead:
  a descendant rule in the project's own stylesheet (`.menu ul { display: flex }`) may give what seems missing.
- `conflicts.mjs`: same property, same condition, one element; a class written twice; `opacity-0` on an element Tab
  reaches with no `inert` (not a field its label shows, nor one already `invisible`, `hidden` or `sr-only`; "check" on
  a field with no label). Each pair that may be deliberate is tagged: `partial` (the loser still sets other
  properties; `use <class>` when one class says the rest, which `--fix` swaps in), `overrides @utility`,
  `toggled by <file>` (a script's `classList` adds or removes one of the two, or, with a prefix, the script holds it in a
  string, a variable's value too, and it names the element outside a comment: the value of its `id`, `ref` or a `data-*`
  attribute), `toggled by ? (class used in: …)` when no script
  names it, `set by a template branch` (the winner comes with an `{% if %}`, the loser is always there), or
  `known pattern` (a side made transparent, padding set again after `not-sr-only`, `p-2 pr-3`: printed last of all). Tagged
  lines print last. Not reported: `col-span-*` with `col-start-*` (the standard pair). An `@apply` inside an
  `@utility` with a comment right above it, or above the `@utility`, is skipped. Stderr counts the class attributes
  with template conditionals and lists each `file:line`, for check G.
- `design-system.mjs`: arbitrary values (container and breakpoint variants too), Tailwind 3 syntax, classes one shorter class gives, any class not in
  Tailwind's canonical form (`hover:[&[href]]:x` is `hover:[[href]]:x`, as IntelliSense says), lists that repeat an
  `@utility`, a custom `@utility` or `@theme` token nothing uses (naming the project's token of the same value), a
  Tailwind grey beside the project's own grey.

Flags (or a `tailwind-audit.config.json` in the project root with the same keys): `--css`, `--prefix <p|none>`
(detected from the CSS by default), `--include src,app` (folders or files; default: the usual source folders that
exist), `--exclude legacy/,generated` (substrings of the path), `--root`, `--changed <base>` (only files changed
since the base, committed or not: staged, unstaged and new files count; use it when the scope is the diff),
`--input <entry.css>` (found by default: with the project's `@tailwindcss/node`, Tailwind itself says which classes
exist and which spelling is canonical), `--fix` (applies the safe fixes: a repeated class, an arbitrary value a step
gives exactly in the same unit (px for rem is reported, not fixed), Tailwind 3 syntax, the canonical form, one shorter class; not in a list with a template expression or
a branch tag; review the diff), `--from-v3` (a project migrated from Tailwind 3: also the names that compile to
something else in 4), `--json`, `--format github` (annotations for CI). `--include` must cover every folder that
holds templates; every `.css` file under the root counts as defining classes wherever it lives. Keep only the
output lines inside the scope; stderr says which (`scope: N changed files` or `scope: whole project`): check it
before reading the findings. Exit code 1 means findings, not a crash; 2 is a usage error (an unknown flag too).

Done when: the checks ran on a fresh build and their output for the scope is saved to a file.

## 3. Triage every finding

Each line ends in one verdict, fixed or kept with a reason. `references/checks.md` sections A, B, E and F list the
verdicts that recur (toggled classes, deliberate overrides, partial overrides, values kept on purpose).

A "deliberate" or "kept" verdict needs evidence, cited as `file:line`: a comment, the project's rules, the commit that
added it (`git log -L<line>,<line>:<file>` or `git blame`), or the script that toggles the class. A claim about runtime
behaviour ("a re-render restores it", "JS removes it") cites the code that does it. A tag from the script
(`toggled by …`) is a lead, not the proof: read the toggle. With no evidence the verdict is `unverified`, and the
report says so. A kept line can still hold another finding (a class written with `{% if %}` is section G whatever the
pair's verdict).

Done when: no checker line in scope is left without a verdict.

## 4. Apply the manual checks

The checkers only compare classes with classes and with the theme. Walk `references/checks.md` sections C to I over
every file in scope: cancelled by a stylesheet or an attribute, theme values the rules retire, lists that repeat part
of an `@utility`, state in template conditionals, `prose`, doubled lines, resting shadows.

Done when: every section has been applied to every file in scope. The report lists each section C to I with what was
searched and what was found, or why it was skipped; a section not run is never reported as done.

## 5. Fix and verify

1. Edit, rebuild to `"$TMP/tw-audit.css"`.
2. List the classes the build adds and removes, and justify each added one. The pattern finds a class anywhere in a
   selector, not only at the start of a line. Prefix `tw` shown; with none, use
   `'\.(-?[A-Za-z_]|\\.)([A-Za-z0-9_-]|\\.)*'` (it skips numbers like `.5rem`):
   `diff <(grep -oE '\.tw\\:([A-Za-z0-9_-]|\\.)+' "$TMP/tw-before.css" | sort -u) <(grep -oE '\.tw\\:([A-Za-z0-9_-]|\\.)+' "$TMP/tw-audit.css" | sort -u)`.
3. Rerun `audit.mjs` on the new build and diff the whole output with the first run:
   `node <skill>/scripts/audit.mjs --css "$TMP/tw-audit.css" > "$TMP/audit-after.txt"`, then
   `diff <(sed -E 's/:[0-9]+  /  /' "$TMP/audit-before.txt" | sort) <(sed -E 's/:[0-9]+  /  /' "$TMP/audit-after.txt" | sort)`
   (line numbers dropped: an edit above a finding moves it).
   Every `<` line is a fix you made, every `>` line is new and gets a verdict (an edit of yours the checker flags, like
   a non-canonical class, is fixed now). Never judge from the tail or the counts alone.
4. A test that asserted a removed class asserts the behaviour instead (the attribute or state that drives it).
5. A change beyond classes (an attribute such as `inert` or `aria-pressed`, a script) is a behaviour change: list it on
   its own in the report, with the case it doesn't cover. Check it in a browser when one is available (open the page,
   Tab through the element, toggle its state); otherwise say it was not checked.
6. Lessons go into the project's agent instructions (`AGENTS.md` or `CLAUDE.md`, the section on UI or CSS). A lesson
   is a rule the next session would otherwise get wrong again: a canonical spelling the checker had to correct, a
   pattern this audit settled (how the project hides an element: `inert` plus `inert:opacity-0`), a deliberate
   override and its reason, a recurring false positive and why it is kept. One line each, with an example class. Not
   a lesson: the list of fixes (that's the report). Write them, or say in the report why there were none.

Done when: the before/after diff of the output has a verdict for every line, and step 6 is written or explained.

## 6. Report

Per file: what was removed or replaced, and why (one line each). Then the findings kept, with their reason and its
evidence (`unverified` when there is none), the bugs found on the way, the behaviour changes apart (step 5.5), each
manual section C to I with its result, and the debt counted (section G). Say what was not checked (a browser check,
the test suite, a manual section skipped).
