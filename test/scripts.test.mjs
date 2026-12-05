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
import { variants } from "../skills/tailwind-class-audit/scripts/css-index.mjs";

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
  assert.match(out, /mt-2 × mt-4 .* wins: mt-4$/m);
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
});

test("design system: values a token or spacing step covers, off-system values, a repeated @utility", () => {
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
  ]);
});

test("design system, prefixed: an unused @utility is read from its source, with prefixed @apply names", () => {
  assert.deepEqual(run("design-system.mjs", "prefixed"), ["index.html:9  tw:rounded tw:border tw:bg-white"]);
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

test("a flag with no value: --include keeps the default, --changed is a usage error", () => {
  assert.equal(spawn("conflicts.mjs", "plain", "--include").status, 1);
  assert.throws(() => spawn("conflicts.mjs", "plain", "--changed"), /needs a base/);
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

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/polish"), dir, { recursive: true });
  try {
    const r = spawn("audit.mjs", dir, "--fix");
    assert.equal(r.status, 1);
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.equal(lines[0], '<div class="p-4 flex">repeated</div>');
    assert.match(lines[2], /class="bg-\[#3b82f6\] z-50 opacity-50 grid-cols-3"/);
    assert.match(lines[3], /class="bg-\(--brand\) mt-2! shrink-0"/);
    // reported, not fixed: one shorter class, a nearest value
    assert.match(lines[4], /class="w-4 h-4 pt-2 pb-2 px-2 md:mt-1 md:mb-1"/);
    assert.equal(lines[13], '  text-[15px]">multi-line</div>');
    // the element's text keeps the class names it shows; a value a bare class would round is left alone
    assert.equal(lines[15], '<p class="opacity-[0.333] mt-2">mt-2 opacity-[0.333]</p>');
    // the last class of an @apply, before its `;`
    assert.match(fs.readFileSync(path.join(dir, "Comp.vue"), "utf8"), /@apply flex\n {4}p-4;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("regressions: class alone for no-effect, JS-built HTML, end tags in branches, negative values, one-line fixes", () => {
  // no dead class (tw:hidden, tw:group, divide-*), no `+` or `'` repeated, no p-2 × p-4 across {% if %}/{% else %}
  assert.deepEqual(exec("audit.mjs", "regressions").trim().split("\n").sort(), [
    "index.html:2  tw:m-[-4px]  use tw:-m-1 (--spacing: 0.25rem)",
    "index.html:2  tw:top-[-10px]  use tw:-top-2.5 (--spacing: 0.25rem)",
    "index.html:3  tw:p-[8px]  use tw:p-2 (--spacing: 0.25rem)",
    "index.html:3  tw:p-[8px]  use tw:p-2 (--spacing: 0.25rem)",
  ]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tw-audit-"));
  fs.cpSync(path.join(here, "fixtures/regressions"), dir, { recursive: true });
  try {
    spawn("audit.mjs", dir, "--fix");
    const lines = fs.readFileSync(path.join(dir, "index.html"), "utf8").split("\n");
    assert.equal(lines[1], '<div class="tw:-m-1 tw:-top-2.5"></div>');
    assert.equal(lines[2], '<div class="tw:p-2"><span class="tw:p-2"></span></div>');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
