# Checks

Each section: what to look for, how to find it, the fix. The project's design rules decide the values; the greps here
only find candidates. Run them from the project root over its source folders (`src` below).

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
- **Unused group name:** `group/card` that no `group-*/card:` variant reads, in markup or `@apply`. Fix: delete the
  name (keep a bare `group` if a `group-*:` variant still needs it).
- **Kept:** a library's or the project's own unprefixed classes (`hidden` toggled by a framework's JS). The script
  already skips class names any scanned stylesheet or `<style>` defines; widen `--include` if one is missed.
- Without a prefix only what looks like Tailwind is judged (a variant, an arbitrary value, a utility root such as
  `bg-`, `text-`, `p-`): a misspelt name outside those roots goes unseen.

## B. Cancelled by another class (`scripts/conflicts.mjs`)

Two classes set the same property under the same condition: the one later in the compiled CSS wins (a variant with
an attribute selector, `data-*:` or `aria-*:`, wins by specificity anywhere). Each line ends in `wins: <class>`,
plus `same value` when both compile to the same text (the loser is redundant there; `2px` and `calc(…)` count as
different, so read the values when a line looks redundant).

- **Remove the loser when it adds nothing:** a utility that already contains it (a custom `@utility container`
  with `mx-auto px-4` plus `px-4`), a shorthand fully overridden (`m-0 my-8` on headings with no side margins),
  `w-full` on an element whose utility sets `width: 100%`.
- **Kept, with the reason the line already shows:**
  - a base that JS or the template toggles away: `flex hidden` where `hidden` comes and goes;
  - a deliberate override of a custom utility: `card items-center` when `card` sets `items-start`;
  - a partial override: `p-2 pr-3` (`p-2` still sets three sides), `border border-t-2`;
  - grid placement: `col-span-*` with `col-start-*`, `row-span-*` with `row-start-*` (the span keeps its end);
  - gradient stops, a spinner's `border-gray-300 border-t-transparent`.
- Template branches (`{% if %}` / `{% else %}` in Liquid, Jinja, Twig, Nunjucks) count as separate lists; a class
  set from an expression (`{{ x }}`, `${x}`, `className={cn(…)}`) is invisible to the script.

## C. Cancelled by a stylesheet

A component's own stylesheet, a base layer or a library already sets the property, often with `!important` or
unlayered (unlayered CSS beats every Tailwind layer). Find: grep the element's non-Tailwind classes in the CSS
(`grep -rn '\.btn--active' src`). Case: `block` on a button that `.btn--active { display: block !important }`
already shows; `transition-colors` on a button whose own class sets `transition: none` on purpose (remove the
utility, keep the rule and its reason). A class set from a template expression (`{{ colors }}`) is still a class:
find the values it can take and grep those.

## D. Cancelled by an attribute

- `inert` stops pointer events, focus and the accessibility tree: `pointer-events-none` (and its
  `data-*:pointer-events-auto`) beside an `inert` toggle adds nothing. An element hidden by `opacity-0` alone is
  still reachable by Tab: it needs `inert`, not `pointer-events-none`.
- A toggle to the default value: `opacity-100` added when `opacity-0` comes off, `visible` when `invisible` does.
- `[hidden]` loses to any `display` utility: an element with both `hidden` attribute and `flex` shows.
Find: `grep -rn 'inert\|pointer-events\|opacity-100' src` and pair them up.

## E. Off-system values

Every value is one of the project's steps: the `@theme` tokens in its entry CSS, the scale its rules name. Candidates:

```sh
grep -rnoE '\b[a-z:-]*(text|bg|border|ring|w|h|p[xytrbl]?|m[xytrbl]?|gap|rounded|leading|tracking)-\[[0-9.]+(px|rem|em)\]' src   # arbitrary sizes
grep -rnoE '\b[a-z:-]*(duration|delay)-[0-9]+\b|transition-all|ease-\[|cubic-bezier' src                                         # timings
grep -rnoE '\b[a-z:-]*(shadow-(sm|md|lg|xl|2xl)|z-[0-9]{3,}|rounded(-[trbl]{1,2})?)["'"'"' ]' src                                   # shadows, z, bare radii
grep -rnoE '\b[a-z:-]*(text|bg|border)-\[#[0-9a-fA-F]{3,8}\]' src                                                               # raw colours
```

Then take an inventory of each family and set it against the steps; it catches valid Tailwind classes the
greps can't call wrong (`text-xs` under a 13px floor, `rounded-2xl` outside a three-radius scale, `border-gray-100`
beside a two-border scale, `text-green-500` where good news has one green):

```sh
for f in 'rounded(-[a-z0-9]+)*' 'shadow(-[a-z0-9]+)*' 'text-(xs|sm|base|lg|[0-9]?xl)' 'duration-[0-9]+' 'z-[0-9]+' \
         '(text|bg|border|ring|fill|stroke)-[a-z]+-[0-9]{2,3}(/[0-9]+)?'; do
  echo "== $f"; grep -rhoE "\b[a-z:-]*$f\b" src | sed -E 's/^.*://' | sort | uniq -c | sort -rn
done
```

Also: colours from Tailwind's default palette where the theme defines its own (`slate-600` beside a `gray-*` scale),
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

`grep -n '^@utility' <entry.css>`, then look for their bodies spelled out in markup (a field's `rounded border
border-gray-300 bg-white focus:…` when `@utility field` exists). A list repeated in 3+ places with no utility
becomes one, with a comment.

## G. State written as template conditionals

`{% if %}` / `{{ cond ? 'a' : 'b' }}` inside `class`, a class name built from a variable to pick a colour. Fix: an
attribute set once (`data-state="open"`, `aria-current`) plus variants (`data-[state=open]:…`, `aria-current:…`),
or one rule keyed by it; JS toggles the attribute, not classes. Find: `grep -rnE 'class="[^"]*(\{%|\{\{|\$\{)' src`.
On a whole-project run this is usually old debt across dozens of files: count it (`… | wc -l`, `grep -l … | wc -l`)
and report it as its own task; refactor only the scope's own new or touched lines.

## H. `prose` where the content isn't free HTML

`prose` styles arbitrary rich text. On structured markup the project writes itself (a list of cards, a field with
known tags) it brings margins and colours to undo with `prose-*:` modifiers: style the elements directly instead.
Find: `grep -rn '\bprose\b' src` and check what each one wraps.

## I. Doubled lines and resting shadows

- Two neighbours each drawing a border where they meet (a tab bar's `border-b` over a sticky toolbar's `border-t`):
  keep the line on the element that needs it when stuck or alone.
- A shadow at rest on a card or a dot (`shadow-md`, `shadow-lg`): a hairline border instead, if the project's rules
  keep shadows for hover and floating panels.
