# MatterBatch — Install & license guide (v0.3.2)

**Publisher:** Folioform Labs  
**Time:** about 2 minutes if Node.js is already installed.

## 1. Requirements

- macOS, Windows, or Linux
- **Node.js 18 or newer** (LTS recommended). Check with:

```bash
node --version
```

If that prints `v18...` or higher you are ready. If it says "command not found" / "'node' is not recognized", install the LTS build from <https://nodejs.org/> and open a **new** terminal.

## 2. Unzip and open a terminal in the folder

1. **Unzip** the download. You get a folder named `matterbatch-v0.3.2`.
2. **Open a terminal** and change into that folder, for example:
   - macOS: in Finder right-click the folder → *Services* → *New Terminal at Folder* (or type `cd ` and drag the folder into Terminal).
   - Windows: in File Explorer open the folder, type `cmd` in the address bar and press Enter.
   - Linux: right-click → *Open in Terminal*.
3. Check you are in the right place: `ls` (macOS/Linux) or `dir` (Windows) should list `bin`, `docs`, `demo-vault`, `README.md`.

All commands below are run from inside this folder. Prefer `node bin/matterbatch.js …` (works the same on every OS). On Windows, PowerShell and Command Prompt are both fine.

## 3. Try it on the included demo vault

```bash
node bin/matterbatch.js scan --root ./demo-vault
node bin/matterbatch.js rename --root ./demo-vault --from tags --to keywords
```

The second command is a **dry run**: it lists what would change and writes nothing.

## 4. Start the local UI on your own folder

```bash
node bin/matterbatch.js serve --root "/path/to/your/vault-or-content"
```

Replace the path with your Obsidian vault or Hugo/Astro/Jekyll `content` folder (**keep the quotes if the path contains spaces**). Tips:

- Type `--root ` and drag the folder into the terminal to insert its path.
- A path starting with `~/…` is expanded to your user home folder (useful when the path is quoted so the shell does not expand `~` itself).

The terminal prints `MatterBatch UI  http://127.0.0.1:8787`. Open that address in your browser. To stop the server, press `Ctrl+C` in the terminal. MatterBatch does not open a browser for you.

> Before trying Apply on real notes, make sure they are backed up or in version control (e.g. git). MatterBatch also saves `.bak` copies before every write (see Safety notes).

## 5. Preview and apply in the UI

1. Pick an **Action** (Set / Add if missing / Rename / Remove) and fill in the key(s).
2. Click **Preview dry-run**. The table shows exactly which files would change. Previews are unlimited and never write.
3. Click **Apply with backup** and confirm.

Messages appear in a coloured box under the buttons (green = done, yellow = Free-edition limit, red = error).

## 6. Free edition vs Pro

| | Free | Pro (license key) |
|---|---|---|
| Scan and list keys | Unlimited | Unlimited |
| Dry-run preview | Unlimited | Unlimited |
| Apply changes | Up to **3 files per run** | Unlimited |
| Saved recipes | — | Yes |

On Free, if an apply would change **more than 3 files**, MatterBatch refuses it, writes nothing, and shows a message pointing to Pro. The limit is counted per run and counts only files that would actually change. It applies equally to the CLI (`--apply`) and the UI.

## 7. Activate your Pro license

MatterBatch Pro uses a **Polar license key**. After purchase, Polar shows the key on the order confirmation / customer portal and includes it with your purchase receipt. Polar keys look like `PREFIX-XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX` (the prefix is set by the publisher).

**Activation needs an internet connection once.** MatterBatch checks the key with Polar (`api.polar.sh`). Only the license key and the publisher's Polar organization ID are sent; your notes are never uploaded.

**Option A — UI:** paste the key into the **License** box (left column) → **Activate**. The badge at the top right changes to *Pro · unlimited apply*.

**Option B — CLI:**

```bash
node bin/matterbatch.js license activate PASTE-YOUR-POLAR-KEY-HERE
node bin/matterbatch.js license status
```

The license is stored on your computer (in a `.matterbatch` folder in your user home), so you only activate once. If the UI server is running while you activate from the CLI, just reload the browser page.

**Online checks and the 7-day offline grace period**

- While you are online, MatterBatch re-checks the license with Polar about once a day (and whenever you run `license status`).
- If Polar cannot be reached (no internet, timeout, Polar temporarily unavailable), Pro keeps working for **up to 7 days after the last successful online check**. The License box and `license status` show how long is left.
- After 7 days without a successful online check, MatterBatch runs as the **Free edition** until it can check the license online again. Your files are never affected.
- If Polar reports that the key is no longer valid (for example revoked after a refund, disabled or expired), Pro is switched off immediately and the saved license is removed.
- If the system clock is set earlier than the last successful check, the offline grace period is not trusted and Pro waits for an online check.
- `--license=<KEY>` can be added to a CLI command to confirm the key that is activated on this computer; it does not activate a key by itself.

To move Pro to another computer, first run `node bin/matterbatch.js license deactivate` on the old one (this also frees the activation on Polar, if the publisher limits activations), then activate on the new computer.

## 8. Saved recipes (Pro)

A recipe is a saved operation you can re-run later.

UI: with Pro active, fill in an operation, type a recipe name under **Saved recipes**, click **Save current operation**. Use **Load** to put it back into the form, then Preview / Apply.

CLI:

```bash
node bin/matterbatch.js recipe save publish set --key status --value published
node bin/matterbatch.js recipe list
node bin/matterbatch.js recipe run publish --root "./demo-vault"            # dry run
node bin/matterbatch.js recipe run publish --root "./demo-vault" --apply    # write
node bin/matterbatch.js recipe delete publish
```

## 9. CLI cheat sheet

```bash
# Inventory keys
node bin/matterbatch.js scan --root "/path/to/vault"

# Dry run: set status (writes nothing)
node bin/matterbatch.js set --root "/path/to/vault" --key status --value published

# Write for real (creates .matterbatch-backup/ inside the root)
node bin/matterbatch.js set --root "/path/to/vault" --key status --value published --apply

# Rename a key
node bin/matterbatch.js rename --root "/path/to/vault" --from tags --to keywords --apply

# Add only when missing
node bin/matterbatch.js add --root "/path/to/vault" --key draft --value false --apply

# Remove a key
node bin/matterbatch.js remove --root "/path/to/vault" --key legacy --apply

# All commands
node bin/matterbatch.js --help
```

Exit codes: `0` success · `1` usage/other error · `2` license activation failed · `3` blocked by the Free-edition limit or a Pro-only feature.

## Optional: install as a command

```bash
npm link
matterbatch serve --root "/path/to/vault"
```

On Windows, `npm link` creates a `matterbatch.cmd` shim. If `matterbatch` is not found afterward, keep using `node bin/matterbatch.js`.

## Safety notes

- Default mode is **dry run**. Nothing is written until you add `--apply` or confirm in the UI.
- Every apply saves copies of the changed files under `<root>/.matterbatch-backup/` (same sub-folders, `.bak` suffix). To undo, copy the `.bak` files back over the originals.
- The tool skips hidden folders and `.obsidian`, `.git`, `.trash`, `node_modules`. Symlinks to files or folders inside the vault are followed; symlink cycles are skipped.
- When MatterBatch rewrites a note, it **keeps** a UTF-8 BOM (if present) and **keeps CRLF** line endings on Windows-authored files.
- Frontmatter is read and rewritten with a small YAML reader that supports the common note shapes (scalars, quoted strings, booleans, numbers, simple lists, one level of nested maps). Comments inside frontmatter are not preserved. Preview first.
- Avoid naming notes after Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`…`COM9`, `LPT1`…`LPT9`) if you share the vault with Windows machines.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `node: command not found` / `'node' is not recognized` | Install Node.js 18+ LTS, then open a new terminal |
| `Cannot find module ... bin/matterbatch.js` | The terminal is not inside the unzipped folder; `cd` into `matterbatch-v0.3.2` |
| `Cannot read directory ... (ENOENT ...)` | The `--root` path does not exist or is misspelled; use quotes around paths with spaces |
| `Port 8787 is already in use` | Another program (or an earlier MatterBatch) uses it; add `--port 8788` and open `http://127.0.0.1:8788` |
| Browser shows a connection error | Keep the terminal running; check the URL/port it printed; allow localhost |
| Scan shows 0 files | Point `--root` at the folder that directly or indirectly contains the `.md` files |
| Apply refused with "Free edition limit" | The run would change more than 3 files. Nothing was written. Activate a Pro license, or narrow the change |
| "License activation failed: Polar did not accept this license key" | Copy the whole key from your receipt or the Polar customer portal, with no missing characters; spaces and line breaks are removed automatically. A refunded key is revoked |
| "License activation failed: Could not reach Polar" | Activation needs internet once. Check your connection, firewall or proxy, then try again |
| "License activation failed: ... activation limit" | The key is already activated on the maximum number of computers. Deactivate it on another computer or in the Polar customer portal |
| Pro stopped working with "offline grace period ended" | Connect to the internet and run `node bin/matterbatch.js license status` |
| "system clock is earlier than the last successful license check" | Correct the computer's date and time, or connect to the internet |
| "permission denied" / read-only file on apply | Close the file in other apps; clear the read-only flag; check folder permissions |
| YAML looks odd after an edit | Restore from `.matterbatch-backup/` and preview again; keep frontmatter to simple keys and lists |

## Refunds & support

- **14-day money-back guarantee:** any buyer of MatterBatch Pro may request a full refund within 14 days of purchase, for any reason, by replying to the purchase receipt email with the order ID. After a refund, the license is treated as revoked and you stop using Pro. If your key was never delivered, we will resend it or refund you. Mandatory local consumer rights still apply. Full text: [product page](https://folioform-labs.github.io/matterbatch/#refund-policy).
- **Support:** reply to your purchase receipt email. A Folioform Labs brand mailbox will be added later; until then there is no separate support address to invent.

## Uninstall

To free the license activation, run `node bin/matterbatch.js license deactivate` first. Then delete the MatterBatch folder. To remove the saved license and recipes, delete the `.matterbatch` folder in your user home (`~/.matterbatch` on macOS/Linux, or the `.matterbatch` folder inside your user profile on Windows). If you used `npm link`, run `npm unlink -g matterbatch`.
