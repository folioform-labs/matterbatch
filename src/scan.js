import fs from "node:fs/promises";
import path from "node:path";
import { splitFrontmatter, applyFrontmatter } from "./frontmatter.js";
import { applyOps } from "./ops.js";
import { enforceApplyLimit } from "./license.js";

const DEFAULT_EXTS = new Set([".md", ".mdx", ".markdown"]);

/**
 * Walk Markdown files under root.
 * Symlinks to files/dirs are followed; directory cycles (via symlinks) are skipped.
 * Hidden names and common vault noise folders are skipped.
 */
export async function walkMarkdownFiles(root, { exts = DEFAULT_EXTS, ignore = [] } = {}) {
  const out = [];
  const ignoreSet = new Set(ignore);
  const seenDirs = new Set();

  async function walk(dir) {
    let realDir;
    try {
      realDir = await fs.realpath(dir);
    } catch (err) {
      throw new Error(`Cannot read directory: ${dir} (${err.message})`);
    }
    if (seenDirs.has(realDir)) return;
    seenDirs.add(realDir);

    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`Cannot read directory: ${dir} (${err.message})`);
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      if (ignoreSet.has(ent.name)) continue;
      const full = path.join(dir, ent.name);

      let st;
      try {
        st = await fs.stat(full); // follows symlinks
      } catch {
        continue; // broken symlink or inaccessible
      }

      if (st.isDirectory()) {
        if (["node_modules", ".git", ".obsidian", ".trash"].includes(ent.name)) continue;
        await walk(full);
      } else if (st.isFile() && exts.has(path.extname(ent.name).toLowerCase())) {
        out.push(full);
      }
    }
  }
  await walk(root);
  return out.sort();
}

export async function scanVault(root, options = {}) {
  const files = await walkMarkdownFiles(root, options);
  const rows = [];
  const keyFreq = new Map();

  for (const file of files) {
    const text = await fs.readFile(file, "utf8");
    const { hasFrontmatter, data } = splitFrontmatter(text);
    const keys = Object.keys(data);
    for (const k of keys) keyFreq.set(k, (keyFreq.get(k) || 0) + 1);
    rows.push({
      file: path.relative(root, file),
      abs: file,
      hasFrontmatter,
      keys,
      data,
    });
  }

  const keys = [...keyFreq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, count]) => ({ key, count }));

  return { root, fileCount: files.length, keys, rows };
}

export async function planOps(root, ops, options = {}) {
  const files = await walkMarkdownFiles(root, options);
  const results = [];

  for (const file of files) {
    try {
      const text = await fs.readFile(file, "utf8");
      const { data, body, hasFrontmatter } = splitFrontmatter(text);
      const { data: next, changes } = applyOps(data, ops);
      const real = changes.filter((c) => !c.skipped);
      const newText = real.length ? applyFrontmatter(text, next) : text;
      results.push({
        file: path.relative(root, file),
        abs: file,
        hasFrontmatter,
        changes,
        wouldChange: real.length > 0,
        beforePreview: hasFrontmatter ? data : {},
        afterPreview: next,
        newText,
        originalText: text,
      });
    } catch (err) {
      results.push({
        file: path.relative(root, file),
        abs: file,
        error: err.message,
        wouldChange: false,
        changes: [],
      });
    }
  }
  return results;
}

export async function applyPlan(results, { dryRun = true, backupDir = null, licenseKey } = {}) {
  // Defense in depth: the writer itself enforces the Free-edition limit (throws PaywallError).
  if (!dryRun) await enforceApplyLimit(results, { explicitKey: licenseKey });
  const applied = [];
  for (const r of results) {
    if (!r.wouldChange || r.error) {
      applied.push({ ...r, written: false });
      continue;
    }
    if (dryRun) {
      applied.push({ ...r, written: false, dryRun: true });
      continue;
    }
    try {
      if (backupDir) {
        const backupPath = path.join(backupDir, r.file + ".bak");
        await fs.mkdir(path.dirname(backupPath), { recursive: true });
        await fs.writeFile(backupPath, r.originalText, "utf8");
      }
      await fs.writeFile(r.abs, r.newText, "utf8");
      applied.push({ ...r, written: true });
    } catch (err) {
      if (err && (err.code === "EACCES" || err.code === "EPERM" || err.code === "EROFS")) {
        throw new Error(
          `Cannot write "${r.file}": permission denied (file may be read-only or locked). ` +
            `Nothing further was written in this run after this file. (${err.code})`
        );
      }
      throw err;
    }
  }
  return applied;
}
