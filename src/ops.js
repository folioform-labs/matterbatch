/** Pure frontmatter operations + dry-run diff helpers. */

export function applyOps(data, ops) {
  const next = structuredClone(data);
  const changes = [];

  for (const op of ops) {
    if (op.type === "set") {
      const before = next[op.key];
      const exists = Object.prototype.hasOwnProperty.call(next, op.key);
      const after = coerce(op.value);
      if (exists && Object.is(before, after)) {
        changes.push({ op: "set", key: op.key, before, after, existed: true, skipped: true, reason: "unchanged" });
      } else if (exists && JSON.stringify(before) === JSON.stringify(after)) {
        changes.push({ op: "set", key: op.key, before, after, existed: true, skipped: true, reason: "unchanged" });
      } else {
        next[op.key] = after;
        changes.push({
          op: "set",
          key: op.key,
          before: exists ? before : undefined,
          after,
          existed: exists,
        });
      }
    } else if (op.type === "remove") {
      if (Object.prototype.hasOwnProperty.call(next, op.key)) {
        const before = next[op.key];
        delete next[op.key];
        changes.push({ op: "remove", key: op.key, before, after: undefined });
      }
    } else if (op.type === "rename") {
      if (Object.prototype.hasOwnProperty.call(next, op.from)) {
        const before = next[op.from];
        if (!Object.prototype.hasOwnProperty.call(next, op.to) || op.overwrite) {
          next[op.to] = before;
          delete next[op.from];
          changes.push({ op: "rename", key: op.from, to: op.to, before, after: before });
        } else {
          changes.push({
            op: "rename",
            key: op.from,
            to: op.to,
            skipped: true,
            reason: "target_exists",
          });
        }
      }
    } else if (op.type === "add_if_missing") {
      if (!Object.prototype.hasOwnProperty.call(next, op.key)) {
        next[op.key] = coerce(op.value);
        changes.push({
          op: "add_if_missing",
          key: op.key,
          before: undefined,
          after: next[op.key],
        });
      }
    } else {
      throw new Error(`Unknown op type: ${op.type}`);
    }
  }

  return { data: next, changes };
}

function coerce(value) {
  if (typeof value !== "string") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith("[") && value.endsWith("]")) {
    try {
      return JSON.parse(value.replace(/'/g, '"'));
    } catch {
      return value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return value;
}

export function summarizeChanges(fileResults) {
  let filesTouched = 0;
  let changeCount = 0;
  let skipped = 0;
  for (const f of fileResults) {
    if (f.error) continue;
    const real = (f.changes || []).filter((c) => !c.skipped);
    if (real.length) {
      filesTouched++;
      changeCount += real.length;
    } else {
      skipped++;
    }
  }
  return { filesTouched, changeCount, skipped, total: fileResults.length };
}
