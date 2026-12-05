# tailwind-class-audit

A Claude Code skill that audits Tailwind CSS 4 classes against what the build really generates, then walks the
checks a script can't make.

Most Tailwind linters read class names as text and match known pairs (`flex` + `block`). This skill reads the
compiled CSS, so it knows what every class declares, custom `@utility` blocks and variants included:

- **Dead classes:** `bg-gray-1000`, `font-xl`, a misspelt variant, `items-center` written without the project's
  prefix. They generate nothing and fail silently.
- **Cancelled classes:** two classes on one element setting the same property under the same condition (same
  breakpoint, same state), so one of them loses: `p-2 px-4`, `hover:bg-blue-600 hover:bg-blue-700`, a custom
  `@utility` that already contains the class next to it. Composed utilities (`translate-x-1 translate-y-2`,
  `text-sm leading-6`) and `{% if %}` / `{% else %}` branches are not reported.
- **Manual checks** the agent applies with the project's own design rules: classes a stylesheet or an attribute
  already cancels (`pointer-events-none` beside `inert`), off-system values, lists that repeat an `@utility`, state
  written as template conditionals, `prose` on structured markup, doubled borders, resting shadows.

## Install

```sh
/plugin marketplace add valitutto/tailwind-class-audit
/plugin install tailwind-class-audit@tailwind-class-audit
```

Or copy `skills/tailwind-class-audit/` into a project's `.claude/skills/`.

Then ask for a cleanup ("find the redundant Tailwind classes in this diff"), or run `/tailwind-class-audit`.

## The scripts on their own

Node 20+, no dependencies.

```sh
npx @tailwindcss/cli -i src/input.css -o /tmp/tw-audit.css
node skills/tailwind-class-audit/scripts/dead-classes.mjs --css /tmp/tw-audit.css
node skills/tailwind-class-audit/scripts/conflicts.mjs   --css /tmp/tw-audit.css
```

| Flag | Default |
|---|---|
| `--css <file>` | the first of `dist/output.css`, `dist/style.css`, `build/output.css`, `public/output.css`, `assets/style.css` |
| `--prefix <p\|none\|auto>` | `auto`: detected from the compiled CSS |
| `--include <a,b>` | the usual source folders that exist (`src`, `app`, `components`, `pages`, `templates`…) |
| `--exclude <a,b>` | nothing; substrings of the path from the root (`campaign`, `legacy/`) |
| `--root <dir>` | the current directory |

The same keys can live in a `tailwind-audit.config.json` at the project root. `--include` should cover every folder
with templates. Every `.css` file under the root (outside `node_modules`, `dist`, `build`, `vendor`…, the compiled
CSS and any other Tailwind build) counts as defining classes, without its folder being scanned as markup.
Excluded files are not reported, but their stylesheets still count as defining classes.

Sources read: `class="…"`, `className="…"` / `{"…"}` / `` {`…`} ``, `class: '…'`, `@apply` in CSS, and with a prefix
any JS string made only of prefixed classes (`classList.add("tw:hidden")`). Classes built from expressions
(`{{ x }}`, `${x}`, `cn(…)` with variables) are invisible to the scripts.

## Limits

- Tailwind 4 only (nested output, `@property`, `prefix:`).
- Without a prefix, dead-class detection judges only tokens that look like Tailwind (a variant, an arbitrary value, a
  utility root).
- "Same condition" is literal: `md:p-2` and `min-[48rem]:p-4` are not compared even when the breakpoints match.
- An audit, not a redesign: what a colour means, how big a tap target is, which layout a section takes are the
  project's decisions; the skill only checks the markup against the rules once they are written.

## Tests

```sh
node --test test/
```

Fixtures are real Tailwind 4 builds; after editing a fixture's markup, rebuild its `output.css` inside its folder
with `npx @tailwindcss/cli -i input.css -o output.css`.

## License

MIT
