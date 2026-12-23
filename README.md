# MatterBatch

**Batch-edit YAML frontmatter across Markdown vaults and content sites (Obsidian, Hugo, Astro, Jekyll).**

By **[Folioform Labs](https://folioform-labs.github.io/)** · [Product page](https://folioform-labs.github.io/matterbatch/) · [Install guide](./docs/INSTALL.md)

Rename a property (`tags` → `keywords`), add `status: published` everywhere, or remove a leftover key across hundreds of notes at once. MatterBatch shows a **dry-run preview of every change first** and saves **backups** before it writes anything. It runs locally on your computer; your notes are never uploaded.

![MatterBatch dry-run preview: renaming the tags key to keywords across a demo vault](./assets/matterbatch-preview.png)

## Download

- **Free edition (zip):** [latest release](https://github.com/folioform-labs/matterbatch/releases/latest) — unzip and run, no install step, no account.
- Or clone this repository: `git clone https://github.com/folioform-labs/matterbatch.git`

**Requirements:** macOS, Windows or Linux · **Node.js 18 or newer** ([nodejs.org](https://nodejs.org/)). No npm dependencies.

## Quick start

```bash
# 1. Check Node.js (needs 18 or newer)
node --version

# 2. Unzip the download and open a terminal in the matterbatch-v0.3.2 folder

# 3. Try it on the included demo vault (read-only scan + dry-run preview)
node bin/matterbatch.js scan --root ./demo-vault
node bin/matterbatch.js rename --root ./demo-vault --from tags --to keywords

# 4. Open the local UI on your own folder
node bin/matterbatch.js serve --root "/path/to/your/vault-or-content"
# then open http://127.0.0.1:8787 in your browser
```

Commands are dry runs unless you add `--apply`. Full steps, CLI cheat sheet and troubleshooting: [docs/INSTALL.md](./docs/INSTALL.md).

## Free vs Pro

| | Free edition | MatterBatch Pro |
|---|---|---|
| Scan folder / list frontmatter keys | Unlimited | Unlimited |
| Dry-run preview (CLI and UI) | Unlimited | Unlimited |
| Apply changes | Up to **3 files per run** | **Unlimited** |
| Automatic backups on apply | Yes | Yes |
| Saved recipes | — | Yes |
| Price | Free | Early bird **US$12**, then **US$29** (one-time) |

The Free limit is enforced by the program itself (CLI and UI): if an apply would change more than 3 files, MatterBatch refuses, writes nothing, and tells you how to upgrade.

**Pro** is unlocked with a Polar license key. Activation needs an internet connection once; afterwards Pro keeps working offline for up to 7 days between online checks with Polar. A revoked key (for example after a refund) turns Pro off at the next online check.

```bash
node bin/matterbatch.js license activate <YOUR-POLAR-LICENSE-KEY>   # needs internet once
node bin/matterbatch.js license status
```

Upgrade to Pro: [folioform-labs.github.io/matterbatch/#pro](https://folioform-labs.github.io/matterbatch/?utm_source=github&utm_medium=readme&utm_campaign=matterbatch#pro)

## Privacy

Your notes never leave your computer. The only online request MatterBatch makes is the Pro license check, which sends your license key and the publisher's Polar organization ID to Polar (`api.polar.sh`). Details: [privacy policy](https://folioform-labs.github.io/privacy/).

## Refunds

**14-day money-back guarantee:** any buyer of MatterBatch Pro may request a full refund within 14 days of purchase, for any reason, by replying to the purchase receipt email with the order ID. See the [refund policy](https://folioform-labs.github.io/refund-policy/).

## Support

- Pro buyers: reply to your purchase receipt email with your order ID.
- Free edition: open an [issue](https://github.com/folioform-labs/matterbatch/issues). Please do not post license keys, order details or personal notes in public issues.

## License

MatterBatch is **source-available, not open source**. You may read the code and use the Free edition at no cost; redistribution and resale are not permitted. See [LICENSE](./LICENSE) and the [terms of use](https://folioform-labs.github.io/terms/).

## Development

```bash
npm test    # runs the Node.js test suite (includes paywall and Polar license tests against a local mock server)
```

The test suite and test data are kept in this repository only; the release zip contains just the files needed to run MatterBatch.
