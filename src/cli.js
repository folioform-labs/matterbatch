import path from "node:path";
import os from "node:os";
import { scanVault, planOps, applyPlan } from "./scan.js";
import { summarizeChanges } from "./ops.js";
import { startServer } from "./server.js";
import {
  FREE_APPLY_LIMIT,
  PaywallError,
  activateLicense,
  deactivateLicense,
  enforceApplyLimit,
  getLicenseStatus,
  licenseFilePath,
} from "./license.js";
import { deleteRecipe, getRecipe, listRecipes, saveRecipe } from "./recipes.js";

const VERSION = "0.3.2";

function usage() {
  return `MatterBatch ${VERSION} — batch YAML frontmatter editor for Markdown vaults

Usage:
  matterbatch scan   --root <dir>
  matterbatch set    --root <dir> --key <name> --value <val> [--apply]
  matterbatch add    --root <dir> --key <name> --value <val> [--apply]
  matterbatch rename --root <dir> --from <a> --to <b> [--apply]
  matterbatch remove --root <dir> --key <name> [--apply]
  matterbatch serve  --root <dir> [--port 8787]

License (Pro):
  matterbatch license activate <KEY>   Activate your Polar Pro license key (needs internet once)
  matterbatch license status           Check the license with Polar and show Free or Pro
  matterbatch license deactivate       Remove the license from this computer (releases its activation slot)

Saved recipes (Pro):
  matterbatch recipe save <name> <set|add|rename|remove> [op flags]
  matterbatch recipe list
  matterbatch recipe run <name> --root <dir> [--apply]
  matterbatch recipe delete <name>

Flags:
  --apply          Write changes (default is dry-run)
  --backup <dir>   Save .bak copies before write (default: <root>/.matterbatch-backup)
  --license <KEY>  Assert the Pro key activated on this computer (or --license=<KEY>)
  --json           Machine-readable output
  --version        Print version

Editions:
  Free: scan + unlimited dry-run preview; --apply writes at most ${FREE_APPLY_LIMIT} files per run.
  Pro : unlimited apply + saved recipes (requires a Polar license key, activated online once;
        works offline for up to 7 days after the last successful check).

Examples:
  node bin/matterbatch.js scan --root ~/Notes
  node bin/matterbatch.js set --root ~/blog/content --key draft --value false
  node bin/matterbatch.js rename --root ~/vault --from tags --to keywords --apply
  node bin/matterbatch.js serve --root ~/vault
`;
}


/** Expand a leading ~/ or ~\\ to the user home (shells expand unquoted ~; quoted paths and Windows need this). */
function expandUserPath(p) {
  if (typeof p !== "string" || p === "") return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      let key = a.slice(2);
      const eq = key.indexOf("=");
      if (eq > 0) {
        args.flags[key.slice(0, eq)] = key.slice(eq + 1);
        continue;
      }
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args.flags[key] = true;
      } else {
        args.flags[key] = next;
        i++;
      }
    } else {
      args._.push(a);
    }
  }
  return args;
}

function parseOps(cmd, flags) {
  if (cmd === "set") {
    if (!flags.key) throw new Error("--key is required");
    if (flags.value === undefined) throw new Error("--value is required");
    return [{ type: "set", key: flags.key, value: flags.value }];
  }
  if (cmd === "add") {
    if (!flags.key) throw new Error("--key is required");
    if (flags.value === undefined) throw new Error("--value is required");
    return [{ type: "add_if_missing", key: flags.key, value: flags.value }];
  }
  if (cmd === "rename") {
    if (!flags.from || !flags.to) throw new Error("--from and --to are required");
    return [{ type: "rename", from: flags.from, to: flags.to, overwrite: !!flags.overwrite }];
  }
  if (cmd === "remove") {
    if (!flags.key) throw new Error("--key is required");
    return [{ type: "remove", key: flags.key }];
  }
  throw new Error(`Unknown operation: ${cmd}. Use set, add, rename or remove.`);
}

async function runOps({ cmd, ops, flags, root, asJson }) {
  const dryRun = !flags.apply;
  const results = await planOps(root, ops);
  const summary = summarizeChanges(results);
  const explicitKey = flags.license;

  let gate = null;
  if (!dryRun) {
    // Code-level paywall: throws PaywallError before anything is written.
    gate = await enforceApplyLimit(results, { explicitKey });
    const backupDir = path.resolve(expandUserPath(typeof flags.backup === "string" ? flags.backup : path.join(root, ".matterbatch-backup")));
    await applyPlan(results, { dryRun: false, backupDir, licenseKey: explicitKey });
    if (!asJson) console.log(`Backup written to ${backupDir}`);
  } else {
    gate = await getLicenseStatus({ explicitKey });
  }

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          dryRun,
          edition: gate.edition,
          freeApplyLimit: FREE_APPLY_LIMIT,
          summary,
          changes: results.filter((r) => r.wouldChange || r.error),
        },
        null,
        2
      )
    );
    return 0;
  }

  console.log(`MatterBatch ${cmd} — ${dryRun ? "DRY RUN" : "APPLIED"} on ${root}  [${gate.edition === "pro" ? "Pro" : "Free"}]\n`);
  console.log(`Files touched: ${summary.filesTouched} / ${summary.total}  |  Changes: ${summary.changeCount}`);
  const show = results.filter((r) => r.wouldChange || r.error).slice(0, 30);
  for (const r of show) {
    if (r.error) {
      console.log(`  ERROR ${r.file}: ${r.error}`);
      continue;
    }
    for (const c of r.changes.filter((x) => !x.skipped)) {
      console.log(
        `  ${r.file}: ${c.op} ${c.key}${c.to ? " → " + c.to : ""}  (${JSON.stringify(c.before)} → ${JSON.stringify(c.after)})`
      );
    }
  }
  if (dryRun && summary.filesTouched) {
    console.log("\nRe-run with --apply to write changes (backups enabled by default).");
    if (gate.edition !== "pro" && summary.filesTouched > FREE_APPLY_LIMIT) {
      console.log(
        `Note: Free edition applies to at most ${FREE_APPLY_LIMIT} files per run; this change touches ${summary.filesTouched}. ` +
          "Activate a Pro license for unlimited apply: node bin/matterbatch.js license activate <KEY>"
      );
    }
  }
  return 0;
}

function printLicenseNotes(s) {
  if (s.message) console.log(s.message);
}

async function runLicense(args) {
  const sub = args._[1] || "status";
  if (sub === "activate") {
    const key = args._[2] || (typeof args.flags.key === "string" ? args.flags.key : "");
    const r = await activateLicense(key);
    if (!r.ok) {
      console.error(`License activation failed: ${r.message}`);
      return 2;
    }
    console.log(`MatterBatch Pro activated (license ${r.licenseId}). Saved to ${licenseFilePath()}`);
    console.log("Unlimited apply and saved recipes are now unlocked on this computer.");
    console.log("The license is re-checked with Polar online about once a day; if you are offline, Pro keeps working for up to 7 days after the last successful check.");
    return 0;
  }
  if (sub === "deactivate") {
    const r = await deactivateLicense();
    console.log("Saved license removed. This computer is back on the Free edition.");
    if (r.remote === "released") console.log("The activation slot on Polar was released.");
    if (r.remote === "not_released") console.log("Note: the activation slot on Polar could not be released (offline?). It can also be removed from the Polar customer portal if enabled.");
    return 0;
  }
  if (sub === "status") {
    const s = await getLicenseStatus({ explicitKey: args.flags.license, force: true });
    if (args.flags.json) {
      console.log(JSON.stringify({ ...s, freeApplyLimit: FREE_APPLY_LIMIT, version: VERSION }, null, 2));
      return 0;
    }
    if (s.edition === "pro") {
      console.log(`Edition: Pro (license ${s.licenseId}) — unlimited apply and saved recipes.`);
      printLicenseNotes(s);
    } else {
      console.log(`Edition: Free — scan and dry-run preview unlimited; apply up to ${FREE_APPLY_LIMIT} files per run.`);
      if (s.storedInvalid || s.invalidExplicit) console.log("A saved or supplied license key is present but not usable.");
      printLicenseNotes(s);
    }
    return 0;
  }
  console.error("Unknown license command. Use: license activate <KEY> | license status | license deactivate");
  return 1;
}

async function runRecipe(args, root, asJson) {
  const sub = args._[1];
  const name = args._[2];
  const opts = { explicitKey: args.flags.license };
  if (sub === "save") {
    if (!name) throw new Error("Usage: recipe save <name> <set|add|rename|remove> [op flags]");
    const ops = parseOps(args._[3], args.flags);
    const saved = await saveRecipe(name, ops, opts);
    console.log(`Saved recipe "${saved.name}": ${JSON.stringify(saved.ops)}`);
    return 0;
  }
  if (sub === "list") {
    const list = await listRecipes(opts);
    if (asJson) console.log(JSON.stringify(list, null, 2));
    else if (!list.length) console.log("No saved recipes yet.");
    else for (const r of list) console.log(`  ${r.name}  ${JSON.stringify(r.ops)}`);
    return 0;
  }
  if (sub === "delete") {
    if (!name) throw new Error("Usage: recipe delete <name>");
    const existed = await deleteRecipe(name, opts);
    console.log(existed ? `Deleted recipe "${name}".` : `No recipe named "${name}".`);
    return 0;
  }
  if (sub === "run") {
    if (!name) throw new Error("Usage: recipe run <name> --root <dir> [--apply]");
    const recipe = await getRecipe(name, opts);
    return runOps({ cmd: `recipe ${name}`, ops: recipe.ops, flags: args.flags, root, asJson });
  }
  console.error("Unknown recipe command. Use: recipe save | list | run | delete");
  return 1;
}

export async function runCli(argv = process.argv.slice(2)) {
  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(VERSION);
    return 0;
  }
  if (!argv.length || argv[0] === "-h" || argv[0] === "--help" || argv[0] === "help") {
    console.log(usage());
    return 0;
  }

  const args = parseArgs(argv);
  const cmd = args._[0];
  const root = path.resolve(expandUserPath(typeof args.flags.root === "string" ? args.flags.root : "."));
  const asJson = !!args.flags.json;

  try {
    if (cmd === "license") return await runLicense(args);
    if (cmd === "recipe") return await runRecipe(args, root, asJson);

    if (cmd === "serve") {
      const port = Number(args.flags.port || 8787);
      await startServer({ root, port });
      await new Promise(() => {});
      return 0;
    }

    if (cmd === "scan") {
      const report = await scanVault(root);
      if (asJson) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`MatterBatch scan — ${report.fileCount} Markdown files in ${root}\n`);
        console.log("Top frontmatter keys:");
        for (const { key, count } of report.keys.slice(0, 20)) {
          console.log(`  ${String(count).padStart(4)}  ${key}`);
        }
        const missing = report.rows.filter((r) => !r.hasFrontmatter).length;
        if (missing) console.log(`\nNotes without frontmatter: ${missing}`);
      }
      return 0;
    }

    if (["set", "add", "rename", "remove"].includes(cmd)) {
      const ops = parseOps(cmd, args.flags);
      return await runOps({ cmd, ops, flags: args.flags, root, asJson });
    }

    console.error(usage());
    return 1;
  } catch (err) {
    if (err instanceof PaywallError) {
      if (asJson) console.log(JSON.stringify({ error: err.message, code: err.code, ...err.details }, null, 2));
      else console.error(`\n[MatterBatch ${err.code}] ${err.message}`);
      return 3;
    }
    console.error(`Error: ${err.message}`);
    return 1;
  }
}
