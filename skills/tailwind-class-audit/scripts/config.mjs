// Options, from `tailwind-audit.config.json` in the project root, then CLI flags:
//   --root <dir>            project root (default: current directory)
//   --css <file>            the compiled Tailwind 4 CSS (required unless one of the usual paths exists)
//   --prefix <p|none|auto>  Tailwind prefix (`tw` for `tw:flex`); default `auto`: detected from the compiled CSS
//   --include <a,b>         source folders or files to scan (default: the usual folders that exist)
//                           every .css file under the root is read anyway for the class names it defines
//   --exclude <a,b>         paths to leave out, matched as substrings of the path from the root (`legacy/`, `generated`)
//   --changed <base>        report only files changed since <base>: committed, staged, unstaged or new
//   --input <file>          the entry CSS (`@import "tailwindcss"`); default: the stylesheet under the root that imports
//                           it. With the project's @tailwindcss/node, dead-classes.mjs asks Tailwind itself which
//                           classes exist
//   --fix                   apply the safe fixes (a repeated class, an arbitrary value a step gives exactly in the same
//                           unit, Tailwind 3 syntax, one shorter class) to the files, then report as usual; never in a list with a
//                           template expression or a branch tag
//   --from-v3               also report Tailwind 3 names Tailwind 4 compiles to something else (`shadow-sm`, `ring`)
//   --json                  findings as a JSON array instead of lines
//   --format github         findings as GitHub Actions annotations (`::warning file=…,line=…::…`)
// Exit code: 0 nothing found, 1 findings, 2 usage error (an unknown flag, a stray argument or a switch given a value,
// `--fix=false`, too). stderr names the scope read: `scope: N changed files` or `scope: whole project`
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const USUAL_SOURCES = [
  "src", "app", "components", "pages", "layouts", "layout", "views", "templates", "resources",
  "sections", "snippets", "blocks", "lib", "public", "content",
];
const USUAL_CSS = ["dist/output.css", "dist/style.css", "build/output.css", "public/output.css", "assets/style.css"];
const EXCLUDED = new Set(["node_modules", ".git", "dist", "build", ".next", ".nuxt", ".svelte-kit", "out", "vendor", "coverage"]);
const EXTENSIONS = [
  ".html", ".htm", ".liquid", ".jsx", ".tsx", ".js", ".ts", ".mjs", ".vue", ".svelte", ".astro", ".php",
  ".twig", ".njk", ".erb", ".hbs", ".mdx", ".css", ".jinja", ".j2", ".cshtml", ".razor", ".heex", ".ex",
];

const VALUED = ["root", "css", "input", "prefix", "include", "exclude", "changed", "format"];
const SWITCHES = ["fix", "from-v3", "json"];

// A typo (`--chnaged`) or the whole command in one argument (`"--css x --changed main"`) is a usage error: skipped,
// it would widen the scope to the whole project with nothing in the output to tell
function flags(argv) {
  const out = {};
  const fail = (msg) => {
    const known = [...VALUED.map((f) => `--${f} <value>`), ...SWITCHES.map((f) => `--${f}`)];
    console.error(`${msg}\nflags: ${known.join(" ")}`);
    process.exit(2);
  };
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([\w-]+)(?:=(.*))?$/s);
    if (!m) fail(`unexpected argument: ${JSON.stringify(argv[i])}`);
    if (SWITCHES.includes(m[1])) {
      // `--fix=false` would read as on and edit the files
      if (m[2] !== undefined) fail(`--${m[1]} takes no value`);
      out[m[1]] = true;
    } else if (VALUED.includes(m[1]))
      // A flag with no value (`--prefix --css x`) is `true` rather than eating the next flag
      out[m[1]] = m[2] ?? (argv[i + 1] === undefined || argv[i + 1].startsWith("--") ? true : argv[++i]);
    else fail(`unknown flag: --${m[1]}`);
  }
  return out;
}

export function detectPrefix(css) {
  // Tailwind 4 writes a prefixed utility as `.tw\:flex`, but a variant (`.md\:flex`) looks the same
  const candidate = css.match(/\.([a-z][\w-]*)\\:(?:flex|block|hidden|grid|relative|absolute|inline-flex)\s*\{/)?.[1];
  if (!candidate) return "";
  // The prefix also goes on Tailwind's theme variables (`--tw-font-sans`), which a project's own `.hidden` or `.grid`
  // in the same build can't fake
  const themeVars = (p) => new RegExp(String.raw`--${p}(?:default-font-family|font-sans|spacing)\s*:`).test(css);
  if (themeVars(`${candidate}-`)) return candidate;
  if (themeVars("")) return "";
  // No theme layer: a bare `.flex` rules the prefix out. Minified CSS has no line breaks
  return /(?:^|[\s,}])\.flex\s*\{/.test(css) ? "" : candidate;
}

export function loadConfig(argv = process.argv.slice(2)) {
  const cli = flags(argv);
  for (const k of ["root", "css", "input"])
    if (cli[k] === true) {
      console.error(`--${k} needs a value`);
      process.exit(2);
    }
  const root = path.resolve(cli.root ?? process.cwd());
  const file = path.join(root, "tailwind-audit.config.json");
  let saved = {};
  try {
    if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`${file}: ${e.message}`);
    process.exit(2);
  }
  const opt = { ...saved, ...cli };

  const css = opt.css ?? USUAL_CSS.find((p) => fs.existsSync(path.join(root, p)));
  if (!css || !fs.existsSync(path.resolve(root, css))) {
    console.error(
      "No compiled CSS. Build it and pass its path, e.g.\n" +
        "  npx @tailwindcss/cli -i src/input.css -o /tmp/tw-audit.css && node <script> --css /tmp/tw-audit.css",
    );
    process.exit(2);
  }
  const cssPath = path.resolve(root, css);
  const cssText = fs.readFileSync(cssPath, "utf8");
  const auto = typeof opt.prefix !== "string" || opt.prefix === "auto";
  const prefix = auto ? detectPrefix(cssText) : opt.prefix === "none" ? "" : opt.prefix;
  // A list from the config file, a comma-separated string from the CLI; a flag given no value keeps the default
  const list = (v, fallback) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : fallback);
  const include = list(opt.include, USUAL_SOURCES)
    .map((d) => path.resolve(root, d.trim()))
    .filter((d) => fs.existsSync(d));
  // Projects that keep templates at the root (plain HTML sites)
  if (!include.length) include.push(root);

  const skip = list(opt.exclude, [])
    .map((s) => s.trim())
    .filter(Boolean);

  if (opt.changed === true) {
    console.error("--changed needs a base to compare with, e.g. --changed main");
    process.exit(2);
  }
  // git would read `--output=x` as its own flag and write a file
  if (typeof opt.changed === "string" && opt.changed.startsWith("-")) {
    console.error(`--changed ${opt.changed}: a base is a branch, tag or commit, not a flag`);
    process.exit(2);
  }
  if (opt.format !== undefined && opt.format !== "github") {
    console.error(`--format ${opt.format}: the only format is github`);
    process.exit(2);
  }
  let changed = null;
  if (opt.changed) {
    const git = (...args) =>
      // quotePath off: `café.html` comes back as itself, not `"caf\303\251.html"`
      execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    try {
      // git writes `/`; findings use the platform's separator (`\` on Windows)
      changed = new Set(
        [
          git("diff", "--name-only", "--relative", `${opt.changed}...HEAD`),
          git("diff", "--name-only", "--relative", "HEAD"),
          git("ls-files", "--others", "--exclude-standard"),
        ].flatMap((out) => out.split("\n").filter(Boolean).map(path.normalize)),
      );
    } catch (e) {
      console.error(`--changed ${opt.changed}: ${e.stderr?.trim() || e.message}`);
      process.exit(2);
    }
  }

  return {
    root, cssPath, cssText, prefix, include, skip, changed, json: Boolean(opt.json), fix: Boolean(opt.fix),
    fromV3: Boolean(opt["from-v3"]), github: opt.format === "github",
    input: typeof opt.input === "string" ? path.resolve(root, opt.input) : null,
    excluded: EXCLUDED, extensions: EXTENSIONS,
  };
}

/** A module or file resolved from the project, as its own imports would (a monorepo's hoisted node_modules
 *  counts); null when the project doesn't have it */
export function resolveFromProject(cfg, id) {
  try {
    return createRequire(path.join(cfg.root, "package.json")).resolve(id);
  } catch {
    return null;
  }
}

/** Whether a check module is the script node was asked to run, rather than imported by audit.mjs */
export const isMain = (url) => process.argv[1] && url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

/** Collects a check's findings, one per `file:line key`. A finding with `fix: { at, from, to }` is applied by
 *  `--fix`: the `from` at offset `at` of its file becomes `to`, or goes when `to` is empty. A list of them is applied
 *  whole or not at all */
export function reporter(cfg, check, noun) {
  const found = new Map();
  return {
    check,
    noun,
    found,
    add(finding, text, key = text) {
      if (cfg.changed && !cfg.changed.has(finding.file)) return;
      // Two elements on one line (a minified template) each keep their fix
      const id = `${finding.file}:${finding.line} ${key} ${[finding.fix ?? []].flat()[0]?.at ?? ""}`;
      if (!found.has(id)) found.set(id, { finding, text });
    },
  };
}

/** Applies the fixes of every check at once, prints the findings as lines, `--json` (with their `check` when there
 *  is more than one) or `--format github`, and sets the exit code */
export function finish(cfg, reports) {
  const all = reports.flatMap((r) => [...r.found.values()].map((f) => ({ ...f, check: r.check })));
  const fixed = cfg.fix ? applyFixes(cfg.root, all.map((f) => f.finding)) : 0;
  const tagged = (f) => (reports.length > 1 ? { check: f.check, ...f.finding } : f.finding);
  if (cfg.json) console.log(JSON.stringify(all.map(tagged), null, 2));
  else if (cfg.github) {
    // GitHub reads `%`, CR and LF in a message as escapes, and `,` and `:` in a property too
    const message = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    const property = (s) => message(s).replace(/,/g, "%2C").replace(/:/g, "%3A");
    const base = fromRepoRoot(cfg.root);
    for (const { finding, text, check } of all) {
      const file = path.join(base, finding.file).split(path.sep).join("/");
      console.log(`::warning file=${property(file)},line=${finding.line},title=${check}::${message(text)}`);
    }
  } else for (const { finding, text } of all) console.log(`${finding.file}:${finding.line}  ${text}`);
  // What was read, so a run on the wrong scope shows
  console.error(cfg.changed ? `scope: ${cfg.changed.size} changed files` : "scope: whole project");
  for (const r of reports) {
    console.error(`${r.found.size} ${r.noun} (prefix: ${cfg.prefix || "none"})`);
    for (const note of r.notes ?? []) console.error(note);
  }
  if (cfg.fix) console.error(`${fixed} fixed`);
  process.exitCode = all.length ? 1 : 0;
}

/** The root's path from its repository's root (`packages/web` in a monorepo), where GitHub places a file; empty
 *  outside a repository */
function fromRepoRoot(root) {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    // git gives the real path: /tmp is /private/tmp on macOS
    return path.relative(top.trim(), fs.realpathSync(root));
  } catch {
    return "";
  }
}

function applyFixes(root, findings) {
  let fixed = 0;
  const byFile = new Map(); // Map.groupBy needs Node 21
  for (const f of findings) {
    const edits = f.fix && [f.fix].flat();
    if (edits?.every((e) => e.at >= 0)) byFile.set(f.file, [...(byFile.get(f.file) ?? []), edits]);
  }
  for (const [file, groups] of byFile) {
    const abs = path.join(root, file);
    let src = fs.readFileSync(abs, "utf8");
    // A finding's edits go in whole, unless one of them touches a token an earlier finding already edits (the first
    // check to fix a token wins)
    const taken = [];
    const overlaps = (e) => taken.some((t) => e.at < t.at + t.from.length && t.at < e.at + e.from.length);
    for (const edits of groups) {
      if (edits.some((e) => src.slice(e.at, e.at + e.from.length) !== e.from || overlaps(e))) continue;
      taken.push(...edits);
      fixed++;
    }
    // From the end of the file back, so each edit leaves the earlier offsets where they were
    for (const { at, from, to } of taken.sort((a, b) => b.at - a.at)) {
      let [start, end] = [at, at + from.length];
      // A repeated class goes with the space before it, or after it at the start of a line; alone on its line, with
      // the line
      const lineStart = src.lastIndexOf("\n", start - 1) + 1;
      const lineEnd = src.indexOf("\n", end);
      if (!to) {
        if (lineEnd !== -1 && !src.slice(lineStart, start).trim() && !src.slice(end, lineEnd).trim())
          [start, end] = [lineStart, lineEnd + 1];
        else if (/[ \t]/.test(src[start - 1] ?? "")) start--;
        else if (/[ \t]/.test(src[end] ?? "")) end++;
      }
      src = src.slice(0, start) + to + src.slice(end);
    }
    // A file whose edits were all skipped keeps its timestamp (no rebuild for a watcher)
    if (taken.length) fs.writeFileSync(abs, src);
  }
  return fixed;
}
