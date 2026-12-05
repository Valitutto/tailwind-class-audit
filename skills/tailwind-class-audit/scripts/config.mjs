// Options, from `tailwind-audit.config.json` in the project root, then CLI flags:
//   --root <dir>            project root (default: current directory)
//   --css <file>            the compiled Tailwind 4 CSS (required unless one of the usual paths exists)
//   --prefix <p|none|auto>  Tailwind prefix (`tw` for `tw:flex`); default `auto`: detected from the compiled CSS
//   --include <a,b>         source folders to scan (default: the usual ones that exist)
//                           every .css file under the root is read anyway for the class names it defines
//   --exclude <a,b>         paths to leave out, matched as substrings of the path from the root (`campaign`, `legacy/`)
import fs from "node:fs";
import path from "node:path";

const USUAL_SOURCES = [
  "src", "app", "components", "pages", "layouts", "layout", "views", "templates", "resources",
  "sections", "snippets", "blocks", "lib", "public", "content",
];
const USUAL_CSS = ["dist/output.css", "dist/style.css", "build/output.css", "public/output.css", "assets/style.css"];
const EXCLUDED = new Set(["node_modules", ".git", "dist", "build", ".next", ".nuxt", ".svelte-kit", "out", "vendor", "coverage"]);
const EXTENSIONS = [
  ".html", ".htm", ".liquid", ".jsx", ".tsx", ".js", ".ts", ".mjs", ".vue", ".svelte", ".astro", ".php",
  ".twig", ".njk", ".erb", ".hbs", ".mdx", ".css",
];

function flags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([\w-]+)(?:=(.*))?$/);
    if (!m) continue;
    out[m[1]] = m[2] ?? argv[++i];
  }
  return out;
}

function detectPrefix(css) {
  // Tailwind 4 writes a prefixed utility as `.tw\:flex`; unprefixed, `.flex`
  const prefixed = css.match(/\.([a-z][\w-]*)\\:(?:flex|block|hidden|grid|relative|absolute|inline-flex)\s*\{/);
  return prefixed && !/\n\s*\.flex\s*\{/.test(css) ? prefixed[1] : "";
}

export function loadConfig(argv = process.argv.slice(2)) {
  const cli = flags(argv);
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
  const prefix = opt.prefix === undefined || opt.prefix === "auto" ? detectPrefix(cssText) : opt.prefix === "none" ? "" : opt.prefix;
  const include = (Array.isArray(opt.include) ? opt.include : (opt.include?.split(",") ?? USUAL_SOURCES))
    .map((d) => path.resolve(root, d.trim()))
    .filter((d) => fs.existsSync(d));
  // Projects that keep templates at the root (plain HTML sites)
  if (!include.length) include.push(root);

  const skip = (Array.isArray(opt.exclude) ? opt.exclude : (opt.exclude?.split(",") ?? []))
    .map((s) => s.trim())
    .filter(Boolean);

  return { root, cssPath, cssText, prefix, include, skip, excluded: EXCLUDED, extensions: EXTENSIONS };
}
