// node --test test/
// Fixtures are real Tailwind 4 builds: after editing a fixture's markup, rebuild its CSS with
//   npx @tailwindcss/cli -i input.css -o output.css   (inside the fixture folder)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectPrefix } from "../skills/tailwind-class-audit/scripts/config.mjs";
import { branchOnly, variants } from "../skills/tailwind-class-audit/scripts/css-index.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, "../skills/tailwind-class-audit/scripts");

// stdout and exit code of a script run on a fixture (a name under fixtures/, or an absolute path)
const spawn = (script, fixture, ...extra) => {
  const r = spawnSync(
    "node",
    [
      path.join(scripts, script),
      // a later --include in `extra` overrides this one
      ...["--root", path.resolve(here, "fixtures", fixture), "--css", "output.css", "--include", "."],
      ...extra,
    ],
    // an unclosed attribute (plain/unclosed.liquid) must fail fast, not backtrack for minutes
    { encoding: "utf8", timeout: 10_000 },
  );
  if (r.error || r.status > 1) throw r.error ?? new Error(r.stderr);
  return r;
};
const exec = (...args) => spawn(...args).stdout;

// A fixture copied to a temporary folder for --fix, with the repo's node_modules so Tailwind's design system loads
const copyFixture = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures", name), dir, { recursive: true });
  fs.symlinkSync(path.join(here, "../node_modules"), path.join(dir, "node_modules"), "dir");
  return dir;
};

const run = (...args) =>
  exec(...args)
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("  ").slice(0, 2).join("  "))
    .sort();

test("conflicts, no prefix", () => {
  assert.deepEqual(run("conflicts.mjs", "plain"), [
    "App.jsx:1  grid × flex",
    "index.html:1  flex × block",
    "index.html:1  p-2 × px-4",
    "index.html:3  hover:bg-blue-600 × hover:bg-blue-700",
    "index.html:4  border × border-t-2",
    "index.html:6  from-white × from-black",
    "index.html:7  mt-4 × my-4",
    "page.liquid:2  mt-2 × mt-4",
    "page.liquid:3  mt-2 × mt-4",
  ]);
});

test("conflicts skip composed utilities and separate {% if %} branches", () => {
  const out = run("conflicts.mjs", "plain").join("\n");
  assert.doesNotMatch(out, /translate-x-1|text-sm|text-left|index\.html:5|vendor\.min/);
});

test("conflicts name the winner: the rule later in the compiled CSS", () => {
  const out = exec("conflicts.mjs", "plain");
  assert.match(out, /p-2 × px-4 {2}\[padding-right, padding-left\] {2}wins: px-4/);
  // mt-4 comes with a branch, mt-2 is always there: no script to look for
  assert.match(out, /mt-2 × mt-4 .* wins: mt-4; set by a template branch$/m);
  assert.match(out, /mt-4 × my-4 .* wins: mt-4, same value/);
});

test("dead classes read the classes of every stylesheet under the root, outside --include too", () => {
  assert.deepEqual(run("dead-classes.mjs", "own-styles", "--include", "templates"), ["templates/card.html:2  top-left"]);
});

test("--exclude leaves files out", () => {
  const out = run("conflicts.mjs", "plain", "--exclude", "App,page.liquid");
  assert.deepEqual(
    out.map((l) => l.split(":")[0]),
    ["index.html", "index.html", "index.html", "index.html", "index.html", "index.html"],
  );
});

test("dead classes, no prefix", () => {
  assert.deepEqual(run("dead-classes.mjs", "plain"), [
    "index.html:2  font-xl",
    "index.html:2  text-gray-1000",
  ]);
});

test("conflicts, prefixed", () => {
  assert.deepEqual(run("conflicts.mjs", "prefixed"), ["index.html:2  tw:p-2 × tw:p-4"]);
});

test("dead classes, prefixed: unknown, missing prefix, unused group; own, built and comment names skipped", () => {
  assert.deepEqual(run("dead-classes.mjs", "prefixed"), [
    "index.html:1  items-center",
    "index.html:2  tw:bg-red-1000",
    "index.html:4  place-content-evenly",
    "index.html:5  tw:group/card",
  ]);
});

test("prefix detection: theme variables decide, not a variant or the project's own .hidden", () => {
  const css = (f) => fs.readFileSync(path.join(here, "fixtures", f, "output.css"), "utf8");
  const minify = (s) => s.replace(/\s*\n\s*/g, "");
  const ownRules = "\n.hidden {\n  display: none;\n}\n.grid {\n  display: grid;\n}\n";
  assert.equal(detectPrefix(minify(css("plain"))), "");
  // `md:grid` without any bare `.flex`
  assert.equal(detectPrefix(css("plain").replace(/\.flex \{[^}]*\}/, "")), "");
  assert.equal(detectPrefix(minify(css("prefixed"))), "tw");
  assert.equal(detectPrefix(css("prefixed") + ownRules), "tw");
  // No theme layer to read
  assert.equal(detectPrefix(".hidden{display:none}.tw\\:flex{display:flex}"), "tw");
  assert.equal(detectPrefix(".flex{display:flex}.md\\:flex{display:flex}"), "");
});

test("class-based dark:, has-[…]: and space-y-* belong to their own class", () => {
  assert.deepEqual(run("conflicts.mjs", "variants"), [
    "index.html:1  dark:bg-black × dark:bg-white",
    "index.html:2  has-[.x]:p-2 × has-[.x]:p-4",
    "index.html:3  space-y-4 × space-y-8",
  ]);
  assert.deepEqual(run("dead-classes.mjs", "variants"), []);
});

test("template branches: one list per path, at any depth", () => {
  const lists = (v) => variants(v).map((l) => l.join(" "));
  assert.deepEqual(lists("a {% if x %}b{% else %}c{% endif %} d"), ["a b d", "a c d"]);
  assert.deepEqual(lists("{% if x %}{% if y %}b{% else %}c{% endif %}{% endif %}"), ["b", "c"]);
  assert.deepEqual(lists("{% if x %}b{% elseif y %}c{% endif %}"), ["b", "c"]);
  assert.deepEqual(lists("{% if x %}b{% endif %} {% if y %}c{% endif %}"), ["b c"]);
  assert.deepEqual(lists("{%- case x -%}{%- when 1 -%}b{%- when 2 -%}c{%- endcase -%}"), ["", "b", "c"]);
  assert.deepEqual(lists("a {% else %} b"), ["a b"]);
  assert.deepEqual([...branchOnly("a {% if x %}b a{% else %}c{% endif %}")], ["b", "c"]);
});

test("expressions: cn(), cva(), ternaries, Vue, Svelte, Blade @class; a list per literal, comments skipped", () => {
  assert.deepEqual(run("conflicts.mjs", "frameworks"), [
    "Button.tsx:1  p-2 × p-4",
    "Button.tsx:4  p-2 × p-4",
    "Button.tsx:7  m-2 × m-4",
    "Card.vue:1  flex × block",
    "index.html:1  p-3! × hover:p-5",
    "index.html:2  md:p-2 × min-[768px]:p-6",
    "index.html:5  p-3! × dark:p-5",
    "page.blade.php:1  mt-2 × mt-4",
    "page.blade.php:1  mt-2 × mt-6",
    "page.blade.php:2  grid × flex",
  ]);
  assert.deepEqual(run("dead-classes.mjs", "frameworks"), [
    "Button.tsx:1  font-xl",
    "Card.vue:1  bg-gray-1000",
    "Item.svelte:1  font-xl",
    "page.blade.php:2  text-gray-1000",
    // not Button.tsx:9 `"text-" + size`: half a name, the rest comes from a variable
  ]);
});

test("conflicts: !important wins under every condition on its element; px and rem breakpoints are one", () => {
  const out = exec("conflicts.mjs", "frameworks");
  assert.doesNotMatch(out, /placeholder:|\*:p-2|before:|_\.foo/);
  assert.match(out, /p-3! × hover:p-5 .* wins: p-3! {3}when @media \(hover: hover\) \| &:hover/);
  assert.match(out, /md:p-2 × min-\[768px\]:p-6 .* wins: md:p-2 {3}when @media \(width >= 48rem\)/);
});

test("template branches: Blade, ERB and PHP tags split like {% if %}", () => {
  const lists = (v) => variants(v).map((l) => l.join(" "));
  assert.deepEqual(lists("a @if($x == ($y)) b @elseif($z) c @else d @endif"), ["a b", "a c", "a d"]);
  assert.deepEqual(lists("<% if a %>b<% else %>c<% end %>"), ["b", "c"]);
  assert.deepEqual(lists("<?php if ($a): ?>b<?php else: ?>c<?php endif; ?>"), ["b", "c"]);
  assert.deepEqual(lists("@container p-2"), ["@container p-2"]);
  // whitespace control `~` (Twig) and `+` (Jinja), and a tag with no keyword (a Liquid comment)
  assert.deepEqual(lists("a {%~ if x ~%}b{%~ else ~%}c{%~ endif ~%}"), ["a b", "a c"]);
  assert.deepEqual(lists("a {%+ if x %}b{% endif %}"), ["a b"]);
  assert.deepEqual(lists("a {% # note %} b"), ["a b"]);
});

test("conflicts: a class of a functional @utility is its override; an @utility in a comment is none", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.writeFileSync(
    path.join(dir, "input.css"),
    '/* @utility p-2 { padding: 1px; } */\n.x::before { content: "/*"; }\n' +
      "@utility tab-* {\n  padding: --value(--spacing);\n}\n/* end */\n",
  );
  fs.writeFileSync(
    path.join(dir, "output.css"),
    ".tab-4 { padding: 1rem; }\n.p-2 { padding: 0.5rem; }\n.px-4 { padding-inline: 1rem; }\n",
  );
  fs.writeFileSync(path.join(dir, "index.html"), '<p class="tab-4 p-2">a</p>\n<p class="p-2 px-4">b</p>\n');
  const out = exec("conflicts.mjs", dir);
  assert.match(out, /tab-4 × p-2 .*overrides @utility tab-\*/);
  assert.doesNotMatch(out, /index\.html:2 .*overrides @utility/);
});

test("design system: values a token or spacing step covers, off-system values and variants, a repeated @utility", () => {
  assert.deepEqual(exec("design-system.mjs", "system").trim().split("\n").sort(), [
    "index.html:1  bg-[#FF5500]  use bg-brand (--color-brand: #ff5500)",
    "index.html:1  p-[12px]  use p-3 (--spacing: 0.25rem)",
    "index.html:1  rounded-[10px]  use rounded-card (--radius-card: 10px)",
    "index.html:1  text-[13px]  use text-caption (--text-caption: 0.8125rem)",
    "index.html:2  bg-[#123456]  no theme token for #123456; nearest bg-sky-950 (--color-sky-950: oklch(29.3% 0.066 243.157), ΔE 2.9)",
    "index.html:2  mt-[13px]  use mt-3.25 (--spacing: 0.25rem)",
    "index.html:2  text-[length:var(--text-caption)]  use text-(length:--text-caption)",
    "index.html:3  rounded border bg-white  repeat @utility field",
    "index.html:5  rounded-full px-2  repeat @utility chip",
    // container and breakpoint variants: a px width the same as a token is not fixed, a rem one is canonical
    "index.html:6  @[250px]:inline  no theme token for 250px in @[250px]; nearest @3xs:inline (--container-3xs: 16rem)",
    "index.html:6  @[28rem]:block  canonical form: use @md:block",
    "index.html:6  @[448px]:flex  use @md:flex (--container-md: 28rem)",
    "index.html:6  @max-[14rem]:text-lg!  no theme token for 14rem in @max-[14rem]; nearest @max-3xs:text-lg! (--container-3xs: 16rem)",
    "index.html:6  max-[48rem]:grid  canonical form: use max-md:grid",
    "index.html:6  min-[700px]:hidden  no theme token for 700px in min-[700px]; nearest sm:hidden (--breakpoint-sm: 40rem)",
    "input.css:10  @utility field  never used",
    "input.css:6  --color-brand  theme token never used",
    "input.css:7  --radius-card  theme token never used",
  ]);
});

test("design system, prefixed: an unused @utility is read from its source, with prefixed @apply names", () => {
  assert.deepEqual(run("design-system.mjs", "prefixed"), [
    "index.html:9  tw:rounded tw:border tw:bg-white",
    "input.css:4  @utility field",
  ]);
});

test("--json and the exit code: 1 with findings, 0 without", () => {
  const found = spawn("dead-classes.mjs", "plain", "--json");
  assert.equal(found.status, 1);
  assert.deepEqual(JSON.parse(found.stdout)[0], {
    file: "index.html",
    line: 2,
    class: "text-gray-1000",
    verdict: "not generated",
  });
  assert.equal(spawn("dead-classes.mjs", "variants").status, 0);
});

test("a flag with no value: --include keeps the default, --changed and --css are usage errors", () => {
  assert.equal(spawn("conflicts.mjs", "plain", "--include").status, 1);
  assert.throws(() => spawn("conflicts.mjs", "plain", "--changed"), /needs a base/);
  // a base that looks like a flag would reach git as one (`--output=x` writes a file)
  assert.throws(() => spawn("conflicts.mjs", "plain", "--changed=--output=x"), /not a flag/);
  // a usage error (exit 2), not a crash that reads as findings (exit 1)
  assert.throws(() => spawn("conflicts.mjs", "plain", "--css"), /--css needs a value/);
});

test("a typo'd flag or the command in one argument is a usage error, and stderr names the scope", () => {
  assert.throws(() => spawn("conflicts.mjs", "plain", "--chnaged", "main"), /unknown flag: --chnaged/);
  assert.throws(() => spawn("conflicts.mjs", "plain", "--changed main --json"), /unexpected argument: "--changed main --json"/);
  assert.throws(() => spawn("conflicts.mjs", "plain", "--json", "main"), /unexpected argument: "main"/);
  // read as on, it would edit the files
  assert.throws(() => spawn("conflicts.mjs", "plain", "--fix=false"), /--fix takes no value/);
  assert.match(spawn("conflicts.mjs", "plain").stderr, /^scope: whole project$/m);
});

test("--changed reports only files changed since the base", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/plain"), dir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  fs.appendFileSync(path.join(dir, "page.liquid"), '<p class="mt-2 mt-4">changed</p>\n');
  try {
    assert.deepEqual(run("conflicts.mjs", dir, "--changed", "HEAD"), [
      "page.liquid:2  mt-2 × mt-4",
      "page.liquid:3  mt-2 × mt-4",
      "page.liquid:4  mt-2 × mt-4",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dead classes: typos, Tailwind 3, stale build, no effect; base styles and {% stylesheet %} count", () => {
  assert.deepEqual(exec("dead-classes.mjs", "polish").trim().split("\n").sort(), [
    "index.html:15  font-xl  not generated",
    "index.html:3  grid-cols-[repeat(3,minmax(0,1fr))]  no effect: nothing makes it a flex or grid container",
    "index.html:6  bg-opacity-50  Tailwind 3 class: use bg-<color>/50",
    "index.html:6  hovr:underline  not generated: did you mean hover:underline?",
    "index.html:6  itmes-center  not generated: did you mean items-center?",
    "index.html:6  justfy-between  not generated: did you mean justify-between?",
    "index.html:7  gap-2  no effect: nothing makes it a flex or grid container",
    "index.html:7  items-center  no effect: nothing makes it a flex or grid container",
    "index.html:8  border-red-500  no effect: no border width",
    "index.html:8  duration-300  no effect: no transition-* class",
    "index.html:8  ring-red-500  no effect: no ring width (ring, ring-2…)",
    "stale.html:1  text-center  valid, but not in the build: rebuild, or add its file to @source",
  ]);
});

test("conflicts: a repeated class, logical sides, Vue <style> @apply, Angular [ngClass]", () => {
  assert.deepEqual(run("conflicts.mjs", "polish"), [
    "Comp.vue:3  mt-2 × mt-4",
    "Comp.vue:6  p-4",
    "index.html:1  p-4",
    "index.html:15  p-2 × p-4",
    "index.html:16  mt-2",
    "index.html:2  pl-2 × ps-4",
  ]);
});

test("design system: bare values, nearest colour and size, Tailwind 3 syntax, one shorter class, token lines", () => {
  assert.deepEqual(exec("design-system.mjs", "polish").trim().split("\n").sort(), [
    "index.html:14  text-[15px]  no theme token for 15px; nearest text-sm (--text-sm: 0.875rem)",
    "index.html:3  bg-[#3b82f6]  no theme token for #3b82f6; nearest bg-blue-500 (--color-blue-500: oklch(62.3% 0.214 259.815), ΔE 2.6)",
    "index.html:3  grid-cols-[repeat(3,minmax(0,1fr))]  use grid-cols-3",
    "index.html:3  opacity-[0.5]  use opacity-50",
    "index.html:3  z-[50]  use z-50",
    "index.html:4  !mt-2  Tailwind 3 syntax: use mt-2!",
    "index.html:4  bg-[var(--brand)]  use bg-(--brand)",
    "index.html:4  flex-shrink-0  Tailwind 3 syntax: use shrink-0",
    "index.html:5  md:mt-1 md:mb-1  use md:my-1",
    "index.html:5  px-2 pt-2 pb-2  use p-2",
    "index.html:5  w-4 h-4  use size-4",
  ]);
});

test("audit.mjs: the three checks in one run, --json tags each finding, --fix applies the safe ones", () => {
  const all = JSON.parse(spawn("audit.mjs", "polish", "--json").stdout);
  assert.deepEqual([...new Set(all.map((f) => f.check))], ["dead-classes", "conflicts", "design-system"]);
  assert.equal(all.length, 12 + 6 + 11);

  const dir = copyFixture("polish");
  try {
    const r = spawn("audit.mjs", dir, "--fix");
    assert.equal(r.status, 1);
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.equal(lines[0], '<div class="p-4 flex">repeated</div>');
    assert.match(lines[2], /class="bg-\[#3b82f6\] z-50 opacity-50 grid-cols-3"/);
    assert.match(lines[3], /class="bg-\(--brand\) mt-2! shrink-0"/);
    // one shorter class, Tailwind confirming it; a nearest value is reported, not fixed
    assert.match(lines[4], /class="size-4 p-2 md:my-1"/);
    assert.equal(lines[13], '  text-[15px]">multi-line</div>');
    // the element's text keeps the class names it shows; a value a bare class would round is left alone
    assert.equal(lines[15], '<p class="opacity-[0.333] mt-2">mt-2 opacity-[0.333]</p>');
    // the last class of an @apply, before its `;`
    assert.match(fs.readFileSync(path.join(dir, "Comp.vue"), "utf8"), /@apply flex\n {4}p-4;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--fix drops a repeated class alone on its line with the line", () => {
  const dir = copyFixture("polish");
  try {
    const page = path.join(dir, "index.html");
    fs.writeFileSync(page, '<div class="flex\n  flex\n  items-center">x</div>\n');
    spawn("conflicts.mjs", dir, "--include", "index.html", "--fix");
    assert.equal(fs.readFileSync(page, "utf8"), '<div class="flex\n  items-center">x</div>\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("regressions: class alone for no-effect, JS-built HTML, end tags in branches, negative values, one-line fixes", () => {
  // no dead class (tw:hidden, tw:group, divide-*), no `+` or `'` repeated, no p-2 × p-4 across {% if %}/{% else %}
  assert.deepEqual(exec("audit.mjs", "regressions").trim().split("\n").sort(), [
    "index.html:2  tw:m-[-0.25rem]  use tw:-m-1 (--spacing: 0.25rem)",
    "index.html:2  tw:top-[-0.625rem]  use tw:-top-2.5 (--spacing: 0.25rem)",
    "index.html:3  tw:p-[0.5rem]  use tw:p-2 (--spacing: 0.25rem)",
    "index.html:3  tw:p-[0.5rem]  use tw:p-2 (--spacing: 0.25rem)",
    "index.html:6  tw:p-[12px]  use tw:p-3 (--spacing: 0.25rem)",
  ]);
  const dir = copyFixture("regressions");
  try {
    spawn("audit.mjs", dir, "--fix");
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.equal(lines[1], '<div class="tw:relative tw:-m-1 tw:-top-2.5"></div>');
    assert.equal(lines[2], '<div class="tw:p-2"><span class="tw:p-2"></span></div>');
    // px and rem match only at the browser's default font size: reported, not fixed
    assert.equal(lines[5], '<div class="tw:p-[12px]">px: reported, not fixed</div>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("edges: see-through colours, a class written three times, a JSX string joined with +, --fix beside an expression or a branch tag, a negative token", () => {
  // no "use bg-black" for a half-transparent black; no "no effect" for items-center when `+` adds classes
  assert.deepEqual(exec("audit.mjs", "edges").trim().split("\n").sort(), [
    "index.html:1  bg-[#00000080]  no theme token for #00000080",
    "index.html:1  border-[#000]  use border-black (--color-black: #000)",
    "index.html:1  text-[rgb(0_0_0/0.5)]  no theme token for rgb(0 0 0/0.5)",
    "index.html:2  p-2  repeated",
    "index.html:2  p-2  repeated",
    "page.liquid:1  p-2  repeated",
    "page.liquid:2  p-[12px]  use p-3 (--spacing: 0.25rem)",
    "page.liquid:3  tracking-[-0.025em]  use tracking-tight (--tracking-tight: -0.025em)",
  ]);
  const dir = copyFixture("edges");
  try {
    const liquid = fs.readFileSync(path.join(dir, "page.liquid"), "utf8");
    spawn("audit.mjs", dir, "--fix");
    assert.equal(fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n")[1], '<div class="p-2">three copies</div>');
    // the copy inside the Liquid default, or inside a branch tag's condition, is no class to edit: those lines stay
    // as written; the negative value becomes its token
    const fixed = fs.readFileSync(path.join(dir, "page.liquid"), "utf8").split("\n");
    assert.deepEqual(fixed.slice(0, 2), liquid.split("\n").slice(0, 2));
    assert.equal(fixed[2], '<p class="tracking-tight">a negative token</p>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("upgrade: keywords, arbitrary modifiers, 4.1 names, --from-v3, rounded corners, unused definitions", () => {
  const out = exec("design-system.mjs", "upgrade", "--from-v3").trim().split("\n");
  assert.deepEqual(out.sort(), [
    "index.html:1  h-[100vh]  use h-screen",
    "index.html:1  max-w-[50%]  use max-w-1/2",
    "index.html:1  min-h-[100dvh]  use min-h-dvh",
    "index.html:1  w-[100%]  use w-full",
    "index.html:1  w-[33.3%]  no theme token for 33.3%",
    "index.html:2  bg-black/[0.5]  arbitrary modifier: use bg-black/50",
    "index.html:2  text-white/[25%]  arbitrary modifier: use text-white/25",
    "index.html:3  bg-gradient-to-r  Tailwind 3 syntax: use bg-linear-to-r",
    "index.html:3  bg-left-top  renamed in Tailwind 4.1: use bg-top-left",
    "index.html:3  break-words  renamed in Tailwind 4.1: use wrap-break-word",
    "index.html:4  outline-none  Tailwind 3 name, other CSS in 4: v3's look is outline-hidden",
    "index.html:4  ring  Tailwind 3 name, other CSS in 4: v3's look is ring-3",
    "index.html:4  rounded  Tailwind 3 name, other CSS in 4: v3's look is rounded-sm",
    "index.html:4  shadow-sm  Tailwind 3 name, other CSS in 4: v3's look is shadow-xs",
    "index.html:5  rounded-tl-lg rounded-tr-lg  use rounded-t-lg",
    "index.html:5  w-4 h-4  use size-4",
    "index.html:6  w-4 h-4  use size-4",
    "index.html:15  h-[1rem]  use h-4 (--spacing: 0.25rem)",
    "index.html:15  w-[1rem] h-[1rem]  use size-[1rem]",
    "index.html:15  w-[1rem]  use w-4 (--spacing: 0.25rem)",
    "index.html:18  !break-words  renamed in Tailwind 4.1: use wrap-break-word!",
    "index.html:19  bg-[hsl(0_0%_100%)]  use bg-white (--color-white: #fff, ΔE 0.0)",
    "index.html:19  ease-[cubic-bezier(0.4,0,0.2,1)]  use ease-in-out (--ease-in-out: cubic-bezier(0.4, 0, 0.2, 1))",
    "input.css:17  @utility never-used  never used",
    "input.css:6  --color-retired  theme token never used",
    // a token with the value of another of the project's tokens in its namespace says which (#FF5500 is #ff5500)
    "input.css:9  --color-brand-old  theme token never used, same value as --color-brand",
    // not a Tailwind default (#fff is --color-white): the project may have reset the namespace
    "input.css:10  --color-paper  theme token never used",
  ].sort());
  // without --from-v3, the v3 names are Tailwind 4 classes like any other
  assert.doesNotMatch(exec("design-system.mjs", "upgrade"), /v3's look/);
  // an excluded stylesheet's tokens and utilities are never reported unused
  assert.doesNotMatch(exec("design-system.mjs", "upgrade", "--exclude", "input.css"), /never used/);
});

test("without Tailwind's design system: an unconfirmed keyword is suggested, not fixed; a 4.1 name keeps its Tailwind 3 syntax finding", () => {
  // a copy with no node_modules: only the compiled CSS is read
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/upgrade"), dir, { recursive: true });
  try {
    const out = exec("design-system.mjs", dir);
    assert.doesNotMatch(out, /wrap-break-word/);
    assert.match(out, /^index\.html:1 {2}max-w-\[50%\] {2}use max-w-1\/2$/m);
    assert.match(out, /^index\.html:18 {2}!break-words {2}Tailwind 3 syntax: use break-words!$/m);
    spawn("design-system.mjs", dir, "--fix");
    const first = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n")[0];
    assert.match(first, /max-w-\[50%\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a colour token that reads as NaN (relative colour syntax) is never the nearest", () => {
  // a copy with no node_modules, so Tailwind's default colours don't come first and hide it
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/colors"), dir, { recursive: true });
  try {
    assert.match(exec("design-system.mjs", dir), /^index\.html:1 {2}bg-\[#121212\] {2}use bg-ink \(--color-ink: #111111, ΔE 0\.5\)$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("dist, build… are skipped at the root or beside a package.json only: app/build/ is a route", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.copyFileSync(path.join(here, "fixtures/plain/output.css"), path.join(dir, "output.css"));
  // no package.json at the root (a static site, PHP): its vendor/ is still skipped
  for (const sub of ["app/build", "vendor/bundle", "packages/web/dist"]) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    fs.writeFileSync(path.join(dir, sub, "page.html"), '<div class="p-2 px-4"></div>');
  }
  fs.writeFileSync(path.join(dir, "packages/web/package.json"), "{}");
  try {
    assert.deepEqual(run("conflicts.mjs", dir), [`${path.join("app", "build", "page.html")}:1  p-2 × px-4`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--include a file, a dangling symlink, data-*-class toggles", () => {
  const dir = copyFixture("edges");
  const sub = path.join(dir, "sub");
  fs.mkdirSync(sub);
  // a toggle is checked as one list, never as the element's whole list (no "no effect")
  fs.writeFileSync(
    path.join(sub, "menu.html"),
    '<div class="flex" data-menu-open-class="items-center itmes-start p-[12px]"></div>\n',
  );
  fs.symlinkSync(path.join(sub, "gone.html"), path.join(sub, "dangling.html"));
  const page = path.join("sub", "menu.html");
  try {
    assert.deepEqual(run("dead-classes.mjs", dir, "--include", "sub"), [`${page}:1  itmes-start`]);
    assert.deepEqual(run("dead-classes.mjs", dir, "--include", page), [`${page}:1  itmes-start`]);
    assert.deepEqual(run("design-system.mjs", dir, "--include", page), [`${page}:1  p-[12px]`]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no effect: a component's classes (a prop, a dashed tag) or a template argument are not an element's whole list", () => {
  const dir = copyFixture("edges");
  const sub = path.join(dir, "sub");
  fs.mkdirSync(sub);
  // the component adds `flex` itself; the plain element is still judged, an arrow function in its attributes too
  fs.writeFileSync(
    path.join(sub, "App.jsx"),
    'export const A = () => <Button className="items-center">x</Button>;\n' +
      'export const B = () => <div onClick={() => go()} className="items-center">x</div>;\n',
  );
  fs.writeFileSync(
    path.join(sub, "hero.liquid"),
    "<div>{% render 'button', class: 'items-center' %}</div>\n<script>const o = { class: 'items-center' };</script>\n",
  );
  // a component with a dash (Blade, Vue) is no element; an uppercase tag in plain markup is one
  fs.writeFileSync(
    path.join(sub, "page.blade.php"),
    '<x-button class="items-center">x</x-button>\n<my-card class="items-center"></my-card>\n<DIV class="items-center"></DIV>\n',
  );
  try {
    assert.deepEqual(run("dead-classes.mjs", dir, "--include", "sub"), [
      `${path.join("sub", "App.jsx")}:2  items-center`,
      `${path.join("sub", "page.blade.php")}:3  items-center`,
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no effect: offsets with no position, sticky with no offset, ellipsis with no overflow, empty content again", () => {
  assert.deepEqual(run("dead-classes.mjs", "upgrade"), [
    "index.html:11  text-ellipsis",
    // not the lone after:content-[''] of line 23: it is the class that makes the pseudo-element; not line 24's,
    // beside after:content-none
    "index.html:22  after:content-['']",
    "index.html:7  left-0",
    "index.html:7  top-0",
    "index.html:9  sticky",
  ]);
});

test("--fix: keywords, modifiers, renames, one shorter class unless another class shares a property", () => {
  const dir = copyFixture("upgrade");
  try {
    spawn("audit.mjs", dir, "--fix", "--from-v3");
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.match(lines[0], /class="w-full h-screen max-w-1\/2 min-h-dvh w-\[33.3%\] bg-brand"/);
    assert.match(lines[1], /class="bg-black\/50 text-white\/25 card"/);
    assert.match(lines[2], /class="bg-top-left wrap-break-word bg-linear-to-r from-white"/);
    assert.match(lines[3], /class="shadow-sm rounded outline-none ring"/);
    assert.match(lines[4], /class="size-4 rounded-t-lg"/);
    assert.match(lines[5], /class="w-4 h-4 w-6"/);
    // the per-class fixes and the repeated copy win over the pair they overlap
    assert.match(lines[14], /class="w-4 h-4"/);
    assert.match(lines[15], /class="basis-\[min-content\]"/);
    assert.match(lines[17], /class="wrap-break-word!"/);
    assert.match(lines[21], /class="relative after:absolute after:inset-0"/);
    assert.match(lines[22], /class="after:content-\['']"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--format github prints annotations; another format is a usage error", () => {
  const out = exec("dead-classes.mjs", "upgrade", "--format", "github");
  // the fixture sits in this repository: its path starts from the repository's root
  assert.match(out, /^::warning file=test\/fixtures\/upgrade\/index\.html,line=9,title=dead-classes::sticky/m);
  assert.throws(() => spawn("dead-classes.mjs", "upgrade", "--format", "sarif"), /only format is github/);
});

test("--format github: a --root in a subfolder of the repository gives paths from the repository's root", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/upgrade"), path.join(dir, "web"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  try {
    const out = exec("dead-classes.mjs", path.join(dir, "web"), "--format", "github");
    assert.match(out, /^::warning file=web\/index\.html,line=9,/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("session: canonical form, partial and @utility overrides, JS toggles, opacity-0 without inert, a commented @apply", () => {
  const out = (script) => exec(script, "session").trim().split("\n").sort();
  const conflicts = spawn("conflicts.mjs", "session");
  const lines = conflicts.stdout.trim().split("\n");
  assert.deepEqual([...lines].sort(), [
    // the script that names the element, not the first one that toggles the class
    "index.html:14  tw:flex × tw:hidden  [display]  wins: tw:hidden; toggled by list.js",
    "index.html:15  tw:flex × tw:hidden  [display]  wins: tw:hidden; toggled by ? (class used in: banner.js, index.html, list.js)",
    // a field with no label; the radio inside its <label> and the invisible button are fine
    "index.html:18  tw:opacity-0  check: a field hidden from the eye only; inert would take it off the keyboard too",
    "index.html:19  tw:p-2 × tw:px-5  [padding-right, padding-left]  wins: tw:px-5; partial: tw:p-2 still sets more, use tw:py-2",
    "index.html:2  tw:p-2 × tw:pr-3  [padding-right]  wins: tw:pr-3; partial: tw:p-2 still sets more; known pattern: one side set again",
    "index.html:20  tw:py-2 × tw:pb-10  [padding-bottom]  wins: tw:pb-10; partial: tw:py-2 still sets more, use tw:pt-2",
    "index.html:21  tw:sm:gap-2 × tw:sm:gap-y-4  [row-gap]  wins: tw:sm:gap-y-4; partial: tw:sm:gap-2 still sets more, use tw:sm:gap-x-2   when @media (width >= 40rem) | &",
    // m-0 still sets three sides: no one class says that, so the shorthand set again on one side is idiomatic
    "index.html:22  tw:m-0 × tw:mb-4  [margin-bottom]  wins: tw:mb-4; partial: tw:m-0 still sets more; known pattern: one side set again",
    // no :25-27 (a label's `for`, a hidden attribute, sr-only); md:block shows :28 again, not :31-32
    "index.html:28  tw:opacity-0  hides a focusable element from the eye only: add inert (and tw:inert:opacity-0)",
    // p-2 keeps nothing once px-5 and py-3 win: no class to name
    "index.html:29  tw:p-2 × tw:px-5  [padding-right, padding-left]  wins: tw:px-5; partial: tw:p-2 still sets more",
    "index.html:29  tw:p-2 × tw:py-3  [padding-top, padding-bottom]  wins: tw:py-3; partial: tw:p-2 still sets more",
    "index.html:3  tw:wrapper × tw:px-4  [padding-left, padding-right]  wins: tw:px-4; partial: tw:wrapper still sets more; overrides @utility wrapper",
    // banner.js names `data-index`, but a valued data-* attribute is no hook
    "index.html:30  tw:flex × tw:hidden  [display]  wins: tw:hidden; toggled by ? (class used in: banner.js, index.html, list.js)",
    // hidden comes with the {% if %}: no script to look for
    "index.html:33  tw:flex × tw:hidden  [display]  wins: tw:hidden; set by a template branch",
    // panel.js holds the class in a variable, outside classList, and names the element
    "index.html:34  tw:grid × tw:hidden  [display]  wins: tw:hidden; toggled by panel.js",
    // banner.js says "network" only in a comment; no :36, a span with a start
    "index.html:35  tw:flex × tw:hidden  [display]  wins: tw:hidden; toggled by ? (class used in: banner.js, index.html, list.js)",
    // known patterns: tagged, printed after every other tagged line
    "index.html:37  tw:border-gray-300 × tw:border-t-transparent  [border-top-color]  wins: tw:border-t-transparent; partial: tw:border-gray-300 still sets more; known pattern: a side made transparent",
    "index.html:38  tw:focus-within:not-sr-only × tw:focus-within:py-4  [padding-top, padding-bottom]  wins: tw:focus-within:py-4; partial: tw:focus-within:not-sr-only still sets more; known pattern: set again after not-sr-only   when | &:focus-within",
    // p-4 still keeps padding-right: both sides set again are a known pattern
    "index.html:39  tw:p-4 × tw:pb-2  [padding-bottom]  wins: tw:pb-2; partial: tw:p-4 still sets more; known pattern: one side set again",
    "index.html:39  tw:p-4 × tw:pt-0  [padding-top]  wins: tw:pt-0; partial: tw:p-4 still sets more; known pattern: one side set again",
    "index.html:4  tw:flex × tw:hidden  [display]  wins: tw:hidden; toggled by index.html",
    // no :41, a tabindex of -1; "hidden" in another attribute's value is no hidden attribute
    "index.html:42  tw:opacity-0  hides a focusable element from the eye only: add inert (and tw:inert:opacity-0)",
    "index.html:5  tw:block × tw:inline  [display]  wins: tw:inline",
    "index.html:6  tw:opacity-0  hides a focusable element from the eye only: add inert (and tw:inert:opacity-0)",
    // no input.css:28: the comment above `@utility link-line` gives its reason
    "input.css:15  tw:py-1 × tw:py-0.5  [padding-top, padding-bottom]  wins: tw:py-1",
    "input.css:19  tw:py-1 × tw:py-0.5  [padding-top, padding-bottom]  wins: tw:py-1",
    "input.css:24  tw:py-1 × tw:py-0.5  [padding-top, padding-bottom]  wins: tw:py-1",
  ]);
  // tagged lines print after the plain ones; stderr counts the class attributes with template conditionals
  const at = (line) => lines.findIndex((l) => l.startsWith(`index.html:${line} `));
  assert.ok(at(5) < at(19), "plain conflict (:5) before the partial one (:19)");
  assert.ok(at(19) < at(2), "partial with no pattern (:19) before the known pattern (:2)");
  assert.ok(at(4) < at(37) && at(35) < at(37), "known patterns (:37) after the other tagged lines");
  assert.match(conflicts.stderr, /^1 class attributes with template conditionals in 1 files.*\n  index\.html:33$/m);
  assert.deepEqual(out("design-system.mjs"), [
    "index.html:1  tw:hover:[&[href]]:ring-blue-500  canonical form: use tw:hover:[[href]]:ring-blue-500",
    "index.html:24  tw:text-slate-600  Tailwind's slate beside the project's gray: use tw:text-gray-600?",
    "input.css:18  @utility loose-link  never used",
    "input.css:22  @utility trailing-comment  never used",
    "input.css:8  @utility text-link  never used",
    // no --shadow-flat (md:shadow-flat/50) or --shadow-raised (an @apply): Tailwind writes a shadow's value, not its
    // variable
  ]);
  const dir = copyFixture("session");
  try {
    spawn("audit.mjs", dir, "--fix");
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.equal(lines[0], '<a href="/x" class="tw:hover:[[href]]:ring-blue-500 tw:ring-1">canonical form</a>');
    assert.deepEqual(
      lines.slice(18, 22).map((l) => l.match(/class="([^"]*)"/)[1]),
      ["tw:py-2 tw:px-5", "tw:pt-2 tw:pb-10", "tw:sm:gap-x-2 tw:sm:gap-y-4", "tw:m-0 tw:mb-4"],
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('without a prefix, a plain string in a script is no toggle: style.overflow = "hidden"', () => {
  const dir = copyFixture("polish");
  try {
    fs.appendFileSync(path.join(dir, "index.html"), '<div id="menu" class="flex hidden">x</div>\n');
    fs.writeFileSync(path.join(dir, "menu.js"), 'document.getElementById("menu").style.overflow = "hidden";\n');
    const out = exec("conflicts.mjs", dir, "--prefix", "none");
    assert.match(out, /^index\.html:\d+  flex × hidden  \[display\]  wins: hidden$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a parent's child variant, an @apply outside --include, a comment marker in a CSS string", () => {
  // `*:absolute` and `[&>p]:flex` give the children what they need, not a transition; `@apply btn` in assets/ uses
  // btn; `content-['/*']` opens no comment, so the class after it is in the build; a `>` or `<` in an attribute
  // value keeps the element markup
  assert.deepEqual(run("audit.mjs", "children", "--include", "src"), [
    "src/alone.html:1  top-0",
    "src/alone.html:2  top-0",
    "src/index.html:6  duration-300",
  ]);
});
