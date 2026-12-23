/** Saved recipes (Pro only). A recipe is a named list of frontmatter operations. */
import fs from "node:fs/promises";
import path from "node:path";
import { configDir, requirePro } from "./license.js";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const OP_TYPES = new Set(["set", "add_if_missing", "rename", "remove"]);

export function recipesFilePath() {
  return path.join(configDir(), "recipes.json");
}

async function readAll() {
  try {
    const data = JSON.parse(await fs.readFile(recipesFilePath(), "utf8"));
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

async function writeAll(all) {
  await fs.mkdir(configDir(), { recursive: true });
  await fs.writeFile(recipesFilePath(), JSON.stringify(all, null, 2) + "\n");
}

export function validateRecipe(name, ops) {
  if (!NAME_RE.test(String(name || ""))) {
    throw new Error("Recipe name must be 1-64 chars: letters, digits, dot, dash, underscore.");
  }
  if (!Array.isArray(ops) || !ops.length) throw new Error("Recipe needs at least one operation.");
  for (const op of ops) {
    if (!op || !OP_TYPES.has(op.type)) throw new Error(`Unsupported recipe operation: ${op?.type}`);
    if (op.type === "rename" ? !(op.from && op.to) : !op.key) throw new Error("Recipe operation is missing a key.");
  }
}

export async function saveRecipe(name, ops, opts = {}) {
  await requirePro("Saved recipes", opts);
  validateRecipe(name, ops);
  const all = await readAll();
  all[name] = { name, ops, savedAt: new Date().toISOString() };
  await writeAll(all);
  return all[name];
}

export async function listRecipes(opts = {}) {
  await requirePro("Saved recipes", opts);
  return Object.values(await readAll()).sort((a, b) => a.name.localeCompare(b.name));
}

export async function getRecipe(name, opts = {}) {
  await requirePro("Saved recipes", opts);
  const all = await readAll();
  if (!all[name]) throw new Error(`No saved recipe named "${name}".`);
  return all[name];
}

export async function deleteRecipe(name, opts = {}) {
  await requirePro("Saved recipes", opts);
  const all = await readAll();
  const existed = !!all[name];
  delete all[name];
  await writeAll(all);
  return existed;
}
