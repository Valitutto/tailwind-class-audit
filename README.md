# tailwind-class-audit

A Claude Code skill that audits Tailwind CSS 4 classes against what the build really generates, then walks the
checks a script can't make.

Most Tailwind linters read class names as text and match known pairs (`flex` + `block`). This skill reads the
compiled CSS, so it knows what every class declares, custom `@utility` blocks and variants included:

- **Dead classes:** `bg-gray-1000`, `font-xl`, a misspelt variant, `items-center` written without the project's
  prefix. They generate nothing and fail silently. A typo names the class it meant (`itmes-center`: did you mean
  `items-center`), a Tailwind 3 class its Tailwind 4 form, and with the project's `@tailwindcss/node` a valid class
  the build missed (a stale build, a file outside `@source`) is told apart from an unknown one.
- **Classes with no effect:** `items-center` with nothing making the element flex or grid, `duration-300` with no
  `transition`, a border, ring or shadow colour with no width, `top-0` on an element that isn't positioned, `sticky`
  with no offset to stick at, `text-ellipsis` with no `overflow-hidden` and `whitespace-nowrap`.
- **Cancelled classes:** two classes on one element setting the same property under the same condition (same
  breakpoint, same state), so one of them loses: `p-2 px-4`, `hover:bg-blue-600 hover:bg-blue-700`, a custom
  `@utility` that already contains the class next to it. Not reported: utilities that combine instead of competing
  (`translate-x-1 translate-y-2`, `text-sm leading-6`), and classes in different branches of a template condition,
  which never apply together (`{% if active %}bg-blue-600{% else %}bg-gray-100{% endif %}`). An `!important` class
  with no condition (`p-3!`) also cancels the other class under every condition on the same element (`hover:p-5`,
  not `placeholder:` or `*:`, which style something else).
- **Off the design system:** an arbitrary value a theme token already gives (`text-[13px]` when `--text-caption` is
  13px, `p-[12px]` for `p-3`), an arbitrary size or colour no token gives (with the nearest token; colours compared
  in OKLab, so a hex value finds an `oklch()` token), an arbitrary value Tailwind 4 writes bare (`z-[50]`,
  `bg-[var(--brand)]`, `w-[100%]` is `w-full`, `h-[100vh]` is `h-screen`, `bg-black/[0.5]` is `bg-black/50`),
  Tailwind 3 syntax (`!p-2`, `flex-shrink-0`, `bg-gradient-to-r`), names Tailwind 4.1 renamed (`bg-left-top`,
  `break-words`), classes one shorter class gives (`w-4 h-4` is `size-4`, `rounded-tl-lg rounded-tr-lg` is
  `rounded-t-lg`), a class list that spells out a custom `@utility`, and a custom `@utility` or `@theme` token
  nothing uses. With `--from-v3`, Tailwind 3 names that compile to something else in 4 (`shadow-sm`, `rounded`,
  `ring`), with the class that keeps v3's look.
- **Manual checks** the agent applies with the project's own design rules: classes a stylesheet or an attribute
  already cancels (`pointer-events-none` beside `inert`), values the theme has but the rules retire, state written
  as template conditionals, `prose` on structured markup, doubled borders, resting shadows.

## Install

```sh
/plugin marketplace add valitutto/tailwind-class-audit
/plugin install tailwind-class-audit@tailwind-class-audit
```

Or copy `skills/tailwind-class-audit/` into a project's `.claude/skills/`.

Then ask for a cleanup ("find the redundant Tailwind classes in this diff"), or run `/tailwind-class-audit`.

## The scripts on their own

Node 20+, no dependencies (the project's own `@tailwindcss/node` is used when it is installed).

```sh
npx @tailwindcss/cli -i src/input.css -o /tmp/tw-audit.css
node skills/tailwind-class-audit/scripts/audit.mjs --css /tmp/tw-audit.css   # all three, one pass
node skills/tailwind-class-audit/scripts/dead-classes.mjs --css /tmp/tw-audit.css
node skills/tailwind-class-audit/scripts/conflicts.mjs   --css /tmp/tw-audit.css
node skills/tailwind-class-audit/scripts/design-system.mjs --css /tmp/tw-audit.css
```

| Flag | Default |
|---|---|
| `--css <file>` | the first of `dist/output.css`, `dist/style.css`, `build/output.css`, `public/output.css`, `assets/style.css` |
| `--prefix <p\|none\|auto>` | `auto`: detected from the compiled CSS |
| `--include <a,b>` | the usual source folders that exist (`src`, `app`, `components`, `pages`, `templates`…); folders or files (`src,index.html`) |
| `--exclude <a,b>` | nothing; substrings of the path from the root (`legacy/`, `generated`) |
| `--root <dir>` | the current directory |
| `--changed <base>` | every file; with a base (`main`), only files changed since it: committed, staged, unstaged or new |
| `--input <file>` | the stylesheet under the root that has `@import "tailwindcss"`; used with the project's `@tailwindcss/node` |
| `--fix` | off; with it, the safe fixes are written to the files (a repeated class, an arbitrary value a step gives exactly, a keyword class (`w-full`) when Tailwind confirms it, Tailwind 3 syntax, one shorter class when Tailwind confirms it and no other class on the element sets the same property; never in a class list with a template expression or a branch tag) |
| `--from-v3` | off; with it, Tailwind 3 names Tailwind 4 compiles to something else are reported (a project migrated from 3) |
| `--json` | one line per finding; with it, a JSON array (`audit.mjs`: one array, each finding with its `check`) |
| `--format github` | one line per finding; with it, GitHub Actions annotations on the pull request's lines (paths from the repository's root, also with `--root` in a subfolder) |

Exit code: `0` nothing found, `1` findings, `2` usage error (no compiled CSS, a bad config, a bad `--changed` base, `--root`, `--css` or `--input` with no value).

The same keys can live in a `tailwind-audit.config.json` at the project root. `--include` should cover every folder
with templates. Every `.css` file under the root (outside `node_modules`, the root's or a package's `dist`, `build`, `vendor`…, the compiled
CSS and any other Tailwind build) counts as defining classes, without its folder being scanned as markup. In
templates and scripts only the `<style>` and Liquid `{% style %}` / `{% stylesheet %}` blocks and selector strings
(`querySelector(".x")`, `closest`, `matches`, `$(".x")`) do. Excluded files are not reported, but their stylesheets still count as defining classes.

Sources read:

- `class="…"`, `className="…"` / `{"…"}` / `` {`…`} ``, `class: '…'`, `@apply` in CSS and in the `<style>` block
  of Vue, Svelte and Astro components. Branch tags inside a value split it into one list per path: `{% if %}`
  (Liquid, Jinja, Twig, Nunjucks), `@if(…)` (Blade), `<% if %>` (ERB), `<?php if: ?>`.
- The string literals of an expression, each on its own (which ones apply together depends on runtime values):
  `className={on ? "…" : "…"}`, `cn(…)`, `clsx(…)`, `classnames(…)`, `cva(…)`, `tv(…)`, `twMerge(…)`, Vue and
  Alpine `:class="…"`, Svelte `class={…}` and `class:name={…}`, Astro `class:list={…}`, Blade `@class([…])`, Angular
  `[ngClass]="…"`, `[class]="…"` and `[class.name]="…"`, Phoenix `class={[…]}`.
- With a prefix, any JS string made only of prefixed classes (`classList.add("tw:hidden")`).
- `data-…-class="…"`: classes a script toggles on together, checked as one list but never as the element's
  whole list (no "no effect" finding).

Classes built from expressions (`{{ x }}`, `${x}`, `"text-" + size`) are invisible to the scripts. Built files
(`*.min.*`, or any file with a `sourceMappingURL` comment) are skipped. Theme tokens come from the `@theme` blocks of
the stylesheets under the root, `node_modules/tailwindcss/theme.css` when present, and the compiled CSS (which keeps
only the tokens the markup uses).

## Limits

- Tailwind 4 only (nested output, `@property`, `prefix:`).
- Without a prefix, dead-class detection judges only tokens that look like Tailwind (a variant, an arbitrary value, a
  utility root), or a dashed name one edit from a utility.
- "Same condition" is the same selector and the same media query once `px` is turned into `rem`: `md:p-2` and
  `min-[768px]:p-4` are compared, `hover:` and `focus:` are not. A class written twice in one list is reported too.
- Inside an expression, classes in two different literals are never compared (`cn("p-2", big && "p-4")`).
- Logical sides are read left to right (`ps-*` is `pl-*`): on an RTL page `pl-2 ps-4` is reported though they set
  different sides.
- Without a prefix, a typo outside the utility roots is caught only with a dash in it (`itmes-center`, not `hiden`).
- Tailwind 3 names that Tailwind 4 still compiles to something else (`shadow-sm`, `rounded-sm`, `outline-none`,
  `ring`) are reported only with `--from-v3`: in a Tailwind 4 project they are ordinary classes.
- `top-0` with no position is judged on the element's classes alone (a `<dialog>` or a `popover` element counts as
  positioned, by the browser): a stylesheet rule keyed by an attribute (`[data-open] { position: fixed }`) can still
  position it.
- An audit, not a redesign: what a colour means, how big a tap target is, which layout a section takes are the
  project's decisions; the skill only checks the markup against the rules once they are written.

## Tests

```sh
npm install   # @tailwindcss/cli: rebuilds the fixtures, and gives the tests Tailwind's design system
node --test test/
```

Fixtures are real Tailwind 4 builds; after editing a fixture's markup, rebuild its `output.css` inside its folder
with `npx @tailwindcss/cli -i input.css -o output.css`. `polish/stale.html` stays out of its build on purpose.

## License

MIT
