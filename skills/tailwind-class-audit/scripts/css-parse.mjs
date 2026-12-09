// A minimal parser for the well-formed CSS Tailwind 4 writes: nested rules, at-rules, declarations. No dependencies.
// Node shapes: { type: "rule", selectors, nodes, parent } | { type: "atrule", name, params, nodes, parent }
//            | { type: "decl", prop, value, important, parent }

/** Splits on `sep` outside strings, parentheses and brackets */
function splitTopLevel(text, sep) {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function declaration(text, parent) {
  const i = text.indexOf(":");
  if (i === -1) return null;
  const prop = text.slice(0, i).trim();
  let value = text.slice(i + 1).trim();
  const important = /!\s*important\s*$/i.test(value);
  if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
  return { type: "decl", prop, value, important, parent };
}

export function parseCss(css) {
  const root = { type: "root", nodes: [] };
  const stack = [root];
  let buf = "";
  let quote = null;
  let depth = 0; // parentheses, so `;` in `url(data:…;…)` stays in the value

  const flushDecl = () => {
    const text = buf.trim();
    buf = "";
    if (!text) return;
    const parent = stack.at(-1);
    if (text.startsWith("@")) {
      const [, name, params] = text.match(/^@([\w-]+)\s*([\s\S]*)$/) ?? [];
      parent.nodes.push({ type: "atrule", name, params: params?.trim() ?? "", nodes: [], parent });
      return;
    }
    const decl = declaration(text, parent);
    if (decl) parent.nodes.push(decl);
  };

  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\\") {
      buf += c + (css[i + 1] ?? "");
      i++;
      continue;
    }
    if (quote) {
      buf += c;
      if (c === quote) quote = null;
      continue;
    }
    // A comment, outside strings: `content: '/*'` opens none
    if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      buf += c;
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === ";" && depth === 0) {
      flushDecl();
      continue;
    }
    if (c === "{" && depth === 0) {
      const head = buf.trim();
      buf = "";
      const parent = stack.at(-1);
      let node;
      if (head.startsWith("@")) {
        const [, name, params] = head.match(/^@([\w-]+)\s*([\s\S]*)$/) ?? [null, head.slice(1), ""];
        node = { type: "atrule", name, params: params.trim(), nodes: [], parent };
      } else node = { type: "rule", selectors: splitTopLevel(head, ","), nodes: [], parent };
      parent.nodes.push(node);
      stack.push(node);
      continue;
    }
    if (c === "}" && depth === 0) {
      flushDecl();
      if (stack.length > 1) stack.pop();
      continue;
    }
    buf += c;
  }
  return root;
}

export function walk(node, fn) {
  for (const child of node.nodes ?? []) {
    fn(child);
    walk(child, fn);
  }
}
