# Checks

Each section: what to look for, how to find it, the fix. The project's design rules decide the values; the greps here
only find candidates. Run them from the project root over the folders that hold templates, set once as an array
(`DIRS=(src)`, or every folder with markup). On a diff scope, run them on the scope's list instead: `xargs grep -nE '<pattern>' < "$TMP/scope.txt"`.

## A. Dead classes (`scripts/dead-classes.mjs`)

A class Tailwind doesn't know generates nothing, silently.

- **Not generated:** a step the theme doesn't have (`bg-gray-1000`, `leading-sm` when `--leading-sm` isn't
  defined), a name that isn't a utility (`font-xl`, `w-content`, `max-w-auto`, `align-center`), an arbitrary value
  with a raw space (`grid-cols-[1fr 2fr]`: write `_`, or `\_` to keep an underscore). Fix: the class the author meant,
  read from what the element should look like, or delete it when the element already looks right (it never applied).
- **Missing prefix** (prefixed projects): `items-center` among `tw:` classes. It never applied, so judge each one by
  what it would do now: delete it when it would change nothing (`justify-start` is the default, `justify-items-*` does
  nothing in a flex row); add the prefix when the author's intent is clear and the page needs it (`flex-wrap` on a
  row of options that overflows a phone), and report that one as a bug fix: the page changes.
  Also reported: an unprefixed token that looks like Tailwind even when no one wrote it with the prefix
  (`place-content-evenly`), and an unprefixed class copied from a framework whose CSS the project doesn't ship (a
  `text-inherit` taken from upstream markup): give it its rule or a utility.
- **Did you mean:** a name one letter away from a utility or a variant (`itmes-center`, `hovr:flex`) names it. Without
  a prefix, a token outside the utility roots is reported only then, and only with a dash, so the project's own
  hooks (`active`, `js-toggle`) stay out. A step off the scale (`gray-1000`) is not a typo.
- **Tailwind 3 class:** `bg-opacity-50` and the other `*-opacity-*` are gone: the colour's `/50` modifier.
- **Valid, but not in the build:** Tailwind knows the class but the build didn't see it: a stale build, or a file
  outside `@source` (or under `@source not`). Needs the project's `@tailwindcss/node` (any Tailwind 4 install has it).
- **No effect:** a class that needs another on the same element: `items-center`, `justify-*`, `gap-*`, `flex-col`,
  `grid-cols-*` with nothing making it a flex or grid container; `duration-*`, `ease-*`, `delay-*` with no
  `transition*`; a border colour with no border width (the base layer counts: preflight gives `hr` one,
  `@tailwindcss/forms` the inputs); `ring-*` colour with no ring width; `ring-offset-*` with no ring or shadow; a
  shadow colour with no shadow; `top-*`, `left-*`, `inset-*` on an element with no `relative`, `absolute`, `fixed` or
  `sticky`; `sticky` with no offset to stick at; `text-ellipsis` with no `overflow-hidden` and `whitespace-nowrap`
  (`truncate` and `line-clamp-*` give them); `after:content-['']` (or `before:`) beside another class of the same
  variants, which already writes `content: var(--tw-content)`, empty by default (`--fix` drops it; not beside another
  `content-*`, a pair `conflicts.mjs` judges). Judged only on markup whose every class Tailwind generates, with no
  expression and no `style` attribute; a display or width coming from a parent's `divide-*` or a framework's JS is still possible. Fix:
  delete it, or add what it needs if the page shows it should apply (a bug fix: the page changes).
- **Unused group name:** `group/card` that no `group-*/card:` variant reads, in markup or `@apply`. Fix: delete the
  name (keep a bare `group` if a `group-*:` variant still needs it).
- **Kept:** a library's or the project's own unprefixed classes (`hidden` toggled by a framework's JS). The script
  skips the class names a stylesheet, a `<style>` or Liquid `{% stylesheet %}` block or a selector string
  (`querySelector(".x")`, `closest`, `matches`, `$(".x")`) defines; widen `--include` if one is missed. A hook only
  JS reads through `classList` and no CSS styles is reported: keep it with its reason.
- Without a prefix only what looks like Tailwind is judged (a variant, an arbitrary value, a utility root such as
  `bg-`, `text-`, `p-`), or a dashed name one edit from a utility: `hiden` goes unseen.

## B. Cancelled by another class (`scripts/conflicts.mjs`)

Two classes set the same property under the same condition: the one later in the compiled CSS wins, unless one is
`!important`. An `!important` class with no condition (`p-3!`) beats the other under every condition on the same
element: `hover:p-5` next to it never applies (the line says `when` it loses), while `placeholder:` or `*:` style
something else and still apply. Each line ends in `wins: <class>`,
plus `same value` when both compile to the same text (the loser is redundant there; `2px` and `calc(…)` count as
different, so read the values when a line looks redundant).

- **Remove the loser when it adds nothing:** a utility that already contains it (a custom `@utility container`
  with `mx-auto px-4` plus `px-4`), a shorthand fully overridden (`m-0 my-8` on headings with no side margins),
  `w-full` on an element whose utility sets `width: 100%`.
- **Kept, with the reason the line already shows:**
  - a base that JS or the template toggles away: `flex hidden` where `hidden` comes and goes;
  - a deliberate override of a custom utility: `card items-center` when `card` sets `items-start`;
  - a partial override: `p-2 pr-3` (`p-2` still sets three sides), `border border-t-2`;
  - grid placement: `col-span-*` with `col-start-*`, `row-span-*` with `row-start-*` (the span keeps its end; not
    reported);
  - gradient stops, a spinner's `border-gray-300 border-t-transparent`.
- Template branches (`{% if %}` in Liquid, Jinja, Twig, Nunjucks; `@if` in Blade; `<% if %>` in ERB; `<?php if: ?>`)
  count as separate lists. In an expression (`cn(…)`, `clsx(…)`, `cva(…)`, a ternary, Vue `:class`) each string
  literal is its own list: `cn("p-2 p-4")` is reported, `cn("p-2", big && "p-4")` is not (with `tailwind-merge`
  behind `cn`, that's a deliberate override). A class built from a variable (`{{ x }}`, `${x}`) is invisible.

- **Repeated:** the same class twice in one list. `--fix` drops the copy (not across template branches).
- Logical sides count as physical ones read left to right: `pl-2 ps-4` is reported. An RTL page swaps them.
- Tags on a line point to a likely "kept" verdict, to confirm, not to accept: `partial: x still sets more` (a partial
  override; `use <class>` names a split with no extra class, `p-2 px-5` -> `py-2 px-5`, and `--fix` applies it;
  otherwise say whether a plainer split exists, `p-2 pr-3` against `py-2 pl-2 pr-3`, and keep the shorter),
  `overrides @utility x` (read what the utility sets at each breakpoint: `wrapper px-4` drops the wrapper's phone
  padding too), `toggled by <file>` (a script that toggles the class, or with a prefix holds it in any string, a
  variable's value too, and names the element, outside a comment, by the value of its `id`, `ref` or a `data-*` attribute: open the
  toggle and check it adds and removes this class on this element), `toggled by ? (class used
  in: …)` (no toggling script names the element: before removing the base class, look for a script that passes the
  class through a variable), `set by a template branch` (the winner comes with an `{% if %}`, the loser is always
  there: check G), `known pattern: …` (an override that is the point of the pair: a side made transparent, the
  spinner `border-gray-300 border-t-transparent`, padding set again after `not-sr-only`, or a shorthand with one
  side or axis set again that no single class says, `p-2 pr-3`; these print last of all).
  Tagged lines print after the untagged ones. An `@apply`
  inside an `@utility` with a comment on its own line right above it, or above the `@utility … {` line, is not
  reported: the comment is its reason.

## C. Cancelled by a stylesheet

A component's own stylesheet, a base layer or a library already sets the property, often with `!important` or
unlayered (unlayered CSS beats every Tailwind layer). Find: grep the element's non-Tailwind classes in the CSS
(`grep -rn '\.btn--active' "${DIRS[@]}"`). Case: `block` on a button that `.btn--active { display: block !important }`
already shows; `transition-colors` on a button whose own class sets `transition: none` on purpose (remove the
utility, keep the rule and its reason). A class set from a template expression (`{{ colors }}`) is still a class:
find the values it can take and grep those.

## D. Cancelled by an attribute

- `inert` stops pointer events, focus and the accessibility tree: `pointer-events-none` (and its
  `data-*:pointer-events-auto`) beside an `inert` toggle adds nothing. An element hidden by `opacity-0` alone is
  still reachable by Tab: it needs `inert`, not `pointer-events-none`. `conflicts.mjs` reports `opacity-0` written
  in the markup of a button, link, field or `tabindex` element with no `inert` attribute, except a field inside its
  `<label>` or named by a `for` (a custom radio or checkbox: it must stay on the keyboard, never add `inert`) and an
  element also `invisible`, `hidden`, `sr-only` (unless a variant shows it again: `hidden md:block`) or with a
  `hidden` attribute; a field with no label gets "check"
  (decide by hand whether it must stay reachable); by hand: `opacity-0` a
  script adds (`grep -rn 'classList.*opacity-0' <js folders>`) and `opacity-0` on a wrapper of controls. Fix: `inert`
  set and removed by the script, and `inert:opacity-0` in place of the toggled class.
- A toggle to the default value: `opacity-100` added when `opacity-0` comes off, `visible` when `invisible` does.
- Tailwind 4's preflight sets `[hidden] { display: none !important }`: the `hidden` attribute beats any `display`
  utility, so `flex` on an element with `hidden` applies only once the attribute comes off (that's the usual toggle,
  keep it). `hidden="until-found"` is the exception. Without preflight, the utility wins and the element shows.
Find: `grep -rn 'inert\|pointer-events\|opacity-0\|opacity-100' "${DIRS[@]}"` plus the scripts, and pair them up.

## E. Off-system values

Every value is one of the project's steps: the `@theme` tokens in its entry CSS, the scale its rules name.

`scripts/design-system.mjs` reports every arbitrary size or colour (`text-[13px]`, `p-[12px]`, `bg-[#ff5500]`,
`rounded-[10px]`): `use <class>` when a token or a spacing step gives the same value (swap it, after the line-height
check below), `no theme token` when none does, with the nearest token (bring it to that step, or keep it with a
comment). Colours are compared in OKLab: a hex value finds an `oklch()` token, `use` when they are the same colour
(ΔE under 0.5), `nearest` with the ΔE otherwise (about 2 is a just visible difference). The same goes for an arbitrary
container or breakpoint variant (`@[250px]:`, `@max-[14rem]:`, `min-[700px]:`) against the `--container-*` and
`--breakpoint-*` tokens: a rem width a token gives is a canonical form (fixed, with the project's Tailwind 4.1.15+;
otherwise `use`, not fixed), a px one is `use` (not fixed: px and rem match only at the browser's default font size).

Also reported, all fixed by `--fix`:
- an arbitrary value Tailwind 4 writes bare: `z-[50]` is `z-50`, `duration-[250ms]` is `duration-250`,
  `opacity-[0.5]` is `opacity-50`, `grid-cols-[repeat(3,minmax(0,1fr))]` is `grid-cols-3`, `border-[2px]` is
  `border-2`, `bg-[var(--brand)]` is `bg-(--brand)`, `bg-black/[0.5]` is `bg-black/50`;
- a size Tailwind names: `w-[100%]` is `w-full`, `w-[50%]` is `w-1/2`, `h-[100vh]` is `h-screen`, `min-h-[100dvh]` is
  `min-h-dvh`, `w-[fit-content]` is `w-fit` (checked against the project's Tailwind);
- Tailwind 3 syntax: `!p-2` is `p-2!`, `flex-shrink-0` is `shrink-0`, `flex-grow` is `grow`, `overflow-ellipsis` is
  `text-ellipsis`, `decoration-slice` is `box-decoration-slice`, `bg-gradient-to-r` is `bg-linear-to-r`;
- names Tailwind 4.1 renamed, when the project's Tailwind has the new one: `bg-left-top` is `bg-top-left`,
  `object-left-top` is `object-top-left`, `break-words` is `wrap-break-word`.

`--fix` leaves a `text-*` size (its token may carry a line height, see below), a shadow, a px value for a rem
step or token (`p-[12px]` for `p-3`: the same only at the browser's default font size), and any class in a list with a
template expression (`{{ … }}`, `${…}`) or a branch tag (`{% if %}`) to a reader. Tailwind 3
names that still compile to something else are reported only with `--from-v3`, with the class that keeps v3's look:
`shadow-sm` is `shadow-xs` in 4, `shadow` is `shadow-sm`, `rounded-sm` is `rounded-xs`, `blur-sm` is `blur-xs`,
`outline-none` is `outline-hidden`, `ring` is `ring-3`. Not fixed: read each against the design (the page may have
been tuned to the new size already).

**One shorter class:** `w-4 h-4` is `size-4`, `pt-2 pb-2` is `py-2`, `pt-2 pb-2 px-2` is `p-2`, `top-0 bottom-0` is
`inset-y-0`, `border-t border-b` is `border-y`, `rounded-tl-lg rounded-tr-lg` is `rounded-t-lg` (same variants, same
value). With the project's Tailwind it is reported only when Tailwind has the class (`w-md h-md` has no `size-md`),
and `--fix` swaps it when no other class on the element sets the same property (`w-4 h-4 w-6` is left alone).

**Never used:** a custom `@utility` no markup, `@apply` or build uses, and a `@theme` token no class and no `var()`
reads (Tailwind writes a theme variable only when something reads it). Delete it, or keep it with a comment when a
future page needs it. A token with the value of another of the project's tokens in its namespace names it
(`--color-blue-800  theme token never used, same value as --color-blue`): keep it when it completes a scale. Not
judged: `@theme inline` tokens, breakpoints and containers (read as values, not variables), a token built from a
string at runtime.

The greps below find what the script doesn't judge:

```sh
grep -rnoE '\b[a-z:-]*(text|bg|border|ring|w|h|p[xytrbl]?|m[xytrbl]?|gap|rounded|leading|tracking)-\[[0-9.]+(px|rem|em)\]' "${DIRS[@]}"   # arbitrary sizes
grep -rnoE '\b[a-z:-]*(duration|delay)-[0-9]+\b|transition-all|ease-\[|cubic-bezier' "${DIRS[@]}"                                         # timings
grep -rnoE '\b[a-z:-]*(shadow-(sm|md|lg|xl|2xl)|z-[0-9]{3,}|rounded(-[trbl]{1,2})?)["'"'"' ]' "${DIRS[@]}"                                # shadows, z, bare radii
grep -rnoE '\b[a-z:-]*(text|bg|border)-\[#[0-9a-fA-F]{3,8}\]' "${DIRS[@]}"                                                                # raw colours
```

Then take an inventory of each family and set it against the steps; it catches valid Tailwind classes the
greps can't call wrong (`text-xs` under a 13px floor, `rounded-2xl` outside a three-radius scale, `border-gray-100`
beside a two-border scale, `text-green-500` where good news has one green):

```sh
for f in 'rounded(-[a-z0-9]+)*' 'shadow(-[a-z0-9]+)*' 'text-(xs|sm|base|lg|[0-9]?xl)' 'duration-[0-9]+' 'z-[0-9]+' \
         '(text|bg|border|ring|fill|stroke)-[a-z]+-[0-9]{2,3}(/[0-9]+)?'; do
  echo "== $f"; grep -rhoE "\b[a-z:-]*$f\b" "${DIRS[@]}" | sed -E 's/^.*://' | sort | uniq -c | sort -rn
done
```

`design-system.mjs` reports a Tailwind grey (`slate`, `zinc`, `neutral`, `stone`, `gray`) beside the one grey the
theme defines, or beside the grey three quarters of the grey classes use (`slate-600` beside a `gray-*` scale).
Also: other colours from Tailwind's default palette where the theme defines its own,
a colour with an opacity modifier (`text-rose-900/80`) or text dimmed with `opacity-60` / `opacity-80` where the
rules name a secondary text colour,
steps the rules retire (a team that keeps one grey for secondary text), and a `transition-*` with no timing when the
project has a timing utility (class lists span lines: read the whole attribute, not the grep line).

Fix: the step with the same meaning. Before swapping, read both classes in the compiled CSS: a `text-*` token can
carry its own line height (`--text-caption--line-height`) where `text-[13px]` set only the size. Convert relative
values at the element's own size: `my-[1em]` on a list set in `text-sm` (14px) is `my-3.5`.

Kept, not drift:
- token definitions (`--ease-ui: cubic-bezier(…)` in `@theme`) and a library's or a standalone page's own CSS;
- a value with a comment giving its reason (a 600ms photo zoom, a `delay-300` matched to a slider's speed, an 11px
  wordmark), and `0` values used as a switch (`duration-0`, `text-[0px]`);
- hits inside comments (the radius grep matches the word "rounded").

## F. A list that repeats an `@utility`

`scripts/design-system.mjs` reports a list whose classes give every property of a custom `@utility` the same value
(`rounded border bg-white` when `@utility field` holds them): replace them with the utility, keeping the classes
that add something. By hand: a list that repeats most of a utility but changes one value (a deliberate variant, or
a reason to give the utility a modifier), and a list repeated in 3+ places with no utility, which becomes one, with a
comment.

## G. State written as template conditionals

`{% if %}` / `{{ cond ? 'a' : 'b' }}` inside `class`, a class name built from a variable to pick a colour. Fix: an
attribute set once (`data-state="open"`, `aria-current`) plus variants (`data-[state=open]:…`, `aria-current:…`),
or one rule keyed by it; JS toggles the attribute, not classes.
Find: `grep -rnE 'class="[^"]*(\{%|\{\{|\$\{)' "${DIRS[@]}"`. `conflicts.mjs` prints on stderr how many class
attributes in scope hold branch tags (`{% if %}`, `@if`, `<% if %>`), and in how many files, then each one's
`file:line`: the judgement stays manual.

Old debt is counted, not skipped: on a diff scope, count the conditionals in every file in scope, not only the
added lines (`xargs grep -cE 'class="[^"]*(\{%|\{\{)' < "$TMP/scope.txt" | grep -v ':0$'`); on a whole-project run, across the
project (`… | wc -l`, `grep -l … | wc -l`). Report it as its own task; refactor only the scope's own new or touched
lines. A line kept for another reason (a toggle, an override) still counts here.

## H. `prose` where the content isn't free HTML

`prose` styles arbitrary rich text. On structured markup the project writes itself (a list of cards, a field with
known tags) it brings margins and colours to undo with `prose-*:` modifiers: style the elements directly instead.
Find: `grep -rn '\bprose\b' "${DIRS[@]}"` and check what each one wraps.

## I. Doubled lines and resting shadows

- Two neighbours each drawing a border where they meet (a tab bar's `border-b` over a sticky toolbar's `border-t`):
  keep the line on the element that needs it when stuck or alone.
- A shadow at rest on a card or a dot (`shadow-md`, `shadow-lg`): a hairline border instead, if the project's rules
  keep shadows for hover and floating panels.
