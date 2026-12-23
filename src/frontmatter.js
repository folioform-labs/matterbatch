/**
 * Minimal YAML frontmatter parse/serialize for common Markdown note shapes.
 * Intentionally small: supports scalars, quoted strings, booleans, numbers,
 * simple arrays (inline and block), and nested maps one level deep.
 *
 * On rewrite, UTF-8 BOM and CRLF vs LF line endings from the original file
 * are preserved so Windows-authored notes stay intact.
 */

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Detect BOM and dominant end-of-line style. */
export function detectTextFormat(text) {
  const bom = typeof text === "string" && text.length > 0 && text.charCodeAt(0) === 0xfeff;
  const raw = bom ? text.slice(1) : String(text ?? "");
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  return { bom, eol, text: raw };
}

export function splitFrontmatter(text) {
  const { bom, eol, text: raw } = detectTextFormat(text);
  const m = raw.match(FM_RE);
  if (!m) return { hasFrontmatter: false, data: {}, body: raw, raw: null, bom, eol };
  return {
    hasFrontmatter: true,
    data: parseYamlLite(m[1]),
    body: raw.slice(m[0].length),
    raw: m[1],
    bom,
    eol,
  };
}

export function parseYamlLite(src) {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const root = {};
  const stack = [{ indent: -1, obj: root }];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const indent = line.match(/^ */)[0].length;
    const trimmed = line.trim();

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;

    if (trimmed.startsWith("- ")) {
      const val = parseScalar(trimmed.slice(2).trim());
      if (!Array.isArray(parent.__array__)) {
        continue;
      }
      parent.__array__.push(val);
      continue;
    }

    const colon = trimmed.indexOf(":");
    if (colon === -1) continue;
    const key = trimmed.slice(0, colon).trim();
    let rest = trimmed.slice(colon + 1).trim();

    if (rest === "" || rest === "|" || rest === ">") {
      const next = lines[i + 1];
      if (next && next.trim().startsWith("- ")) {
        const arr = [];
        const holder = { __array__: arr };
        parent[key] = arr;
        stack.push({ indent, obj: holder });
        continue;
      }
      const child = {};
      parent[key] = child;
      stack.push({ indent, obj: child });
      continue;
    }

    if (rest.startsWith("[") && rest.endsWith("]")) {
      parent[key] = parseInlineArray(rest);
    } else {
      parent[key] = parseScalar(rest);
    }
  }

  return root;
}

function parseInlineArray(s) {
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((p) => parseScalar(p.trim()));
}

function parseScalar(s) {
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

export function serializeFrontmatter(data, eol = "\n") {
  const body = serializeObject(data, 0).trimEnd();
  const block = `---\n${body}\n---\n`;
  return eol === "\r\n" ? block.replace(/\n/g, "\r\n") : block;
}

function serializeValue(value, indent) {
  const pad = "  ".repeat(indent);
  if (value === null || value === undefined) return "null\n";
  if (typeof value === "boolean" || typeof value === "number") return String(value) + "\n";
  if (typeof value === "string") {
    if (value === "" || /[:#\n\[{]|^(true|false|null)$/i.test(value)) {
      return JSON.stringify(value) + "\n";
    }
    return value + "\n";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]\n";
    let out = "\n";
    for (const item of value) {
      if (item !== null && typeof item === "object" && !Array.isArray(item)) {
        out += pad + "-\n" + serializeObject(item, indent + 1);
      } else {
        out += pad + "- " + String(serializeValue(item, 0)).trimEnd() + "\n";
      }
    }
    return out;
  }
  if (typeof value === "object") {
    return "\n" + serializeObject(value, indent);
  }
  return String(value) + "\n";
}

function serializeObject(obj, indent) {
  const pad = "  ".repeat(indent);
  let out = "";
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && typeof v === "object") {
      const serialized = serializeValue(v, indent + 1);
      if (serialized.startsWith("\n")) {
        out += pad + k + ":" + serialized;
      } else {
        out += pad + k + ": " + serialized;
      }
    } else {
      out += pad + k + ": " + String(serializeValue(v, 0)).trimEnd() + "\n";
    }
  }
  return out;
}

export function applyFrontmatter(text, data) {
  const { bom, eol, text: raw } = detectTextFormat(text);
  const { body } = splitFrontmatter(raw);
  const fm = serializeFrontmatter(data, eol);
  let out;
  if (!body || !body.trim()) {
    out = fm;
  } else {
    const trimmedBody = body.replace(/^(\r?\n)+/, "");
    out = fm + eol + trimmedBody;
  }
  return (bom ? "\uFEFF" : "") + out;
}
