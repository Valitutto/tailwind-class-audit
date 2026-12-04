// node --test test/
// Fixtures are real Tailwind 4 builds: after editing a fixture's markup, rebuild its CSS with
//   npx @tailwindcss/cli -i input.css -o output.css   (inside the fixture folder)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.join(here, "../skills/tailwind-class-audit/scripts");

const run = (script, fixture, ...extra) =>
  execFileSync(
    "node",
    [
      path.join(scripts, script),
      ...["--root", path.join(here, "fixtures", fixture), "--css", "output.css", "--include", "."],
      ...extra,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  )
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
    "page.liquid:2  mt-2 × mt-4",
  ]);
});

test("conflicts skip composed utilities and separate {% if %} branches", () => {
  const out = run("conflicts.mjs", "plain").join("\n");
  assert.doesNotMatch(out, /translate-x-1|text-sm|text-left/);
});

test("--exclude leaves files out", () => {
  const out = run("conflicts.mjs", "plain", "--exclude", "App,page.liquid");
  assert.deepEqual(
    out.map((l) => l.split(":")[0]),
    ["index.html", "index.html", "index.html", "index.html"],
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
