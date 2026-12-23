const $ = (id) => document.getElementById(id);

let lastOps = null;
let license = { edition: "free", freeApplyLimit: 3 };

function currentOps() {
  const type = $("opType").value;
  if (type === "rename") {
    return [{ type: "rename", from: $("fromKey").value.trim(), to: $("toKey").value.trim() }];
  }
  if (type === "remove") {
    return [{ type: "remove", key: $("key").value.trim() }];
  }
  return [{ type, key: $("key").value.trim(), value: $("value").value }];
}

function validateOps(ops) {
  const op = ops[0];
  if (op.type === "rename") {
    if (!op.from || !op.to) return "From and To keys are required.";
  } else if (op.type === "remove") {
    if (!op.key) return "Key is required.";
  } else {
    if (!op.key) return "Key is required.";
    if (op.value === undefined || op.value === "") return "Value is required.";
  }
  return null;
}

function describeOps(ops) {
  return (ops || []).map((op) => {
    if (op.type === "rename") return "rename " + op.from + " -> " + op.to;
    if (op.type === "remove") return "remove " + op.key;
    const v = Array.isArray(op.value) ? "[" + op.value.join(", ") + "]" : String(op.value);
    return (op.type === "add_if_missing" ? "add " : "set ") + op.key + " = " + v;
  }).join("; ");
}

function fmtVal(v) {
  if (v === undefined) return '<code class="undef">(not set)</code>';
  return "<code>" + escapeHtml(JSON.stringify(v)) + "</code>";
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showNotice(kind, html) {
  const n = $("notice");
  n.hidden = false;
  n.className = "notice " + kind;
  n.innerHTML = html;
}

function clearNotice() {
  $("notice").hidden = true;
}

/* ---------- license ---------- */

function renderLicense() {
  const pro = license.edition === "pro";
  const badge = $("editionBadge");
  badge.textContent = pro ? "Pro · unlimited apply" : "Free · apply up to " + license.freeApplyLimit + " files/run";
  badge.className = "badge edition " + (pro ? "pro" : "free");
  const note = license.message ? ' <span class="' + (pro ? "warn" : "err") + '">' + escapeHtml(license.message) + "</span>" : "";
  $("licenseState").innerHTML = (pro
    ? '<span class="ok">Pro license active</span>' + (license.licenseId ? " · ID " + escapeHtml(license.licenseId) : "") + (license.offline ? " · offline grace" : "")
    : "Free edition." + (license.storedInvalid ? ' <span class="err">The saved license key is not usable.</span>' : "") + " Paste your Polar Pro license key below to unlock unlimited apply and saved recipes. Activation needs an internet connection once.") + note;
  $("licenseForm").hidden = pro;
  $("btnDeactivate").hidden = !(pro || license.storedInvalid || license.offline);
  $("recipesLocked").hidden = pro;
  $("recipesPanel").hidden = !pro;
}

async function loadLicense() {
  const res = await fetch("/api/license");
  license = await res.json();
  renderLicense();
  if (license.edition === "pro") await loadRecipes();
}

$("btnActivate").onclick = async () => {
  const key = $("licenseKey").value.trim();
  if (!key) return showNotice("err", "Paste your license key first.");
  $("btnActivate").disabled = true;
  try {
    const res = await fetch("/api/license/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice("err", "<strong>License not accepted.</strong> " + escapeHtml(data.error || "Invalid key."));
      return;
    }
    license = data;
    $("licenseKey").value = "";
    renderLicense();
    await loadRecipes();
    showNotice("ok", "<strong>MatterBatch Pro activated.</strong> Unlimited apply and saved recipes are unlocked.");
  } catch (e) {
    showNotice("err", escapeHtml(e.message));
  } finally {
    $("btnActivate").disabled = false;
  }
};

$("btnDeactivate").onclick = async () => {
  if (!confirm("Remove the saved Pro license from this computer? This releases its activation slot on Polar. You can activate it again later.")) return;
  const res = await fetch("/api/license/deactivate", { method: "POST" });
  license = await res.json();
  renderLicense();
  showNotice("ok", "License removed. Back on the Free edition.");
};

/* ---------- recipes (Pro) ---------- */

let recipeCache = [];

async function loadRecipes() {
  const res = await fetch("/api/recipes");
  const data = await res.json();
  if (!res.ok) return;
  recipeCache = data.recipes || [];
  if (!recipeCache.length) {
    $("recipeList").innerHTML = '<div class="muted">No saved recipes yet.</div>';
    return;
  }
  $("recipeList").innerHTML = recipeCache
    .map(
      (r) => '<div class="recipe-item"><div><strong>' + escapeHtml(r.name) + '</strong><div class="ops">' + escapeHtml(describeOps(r.ops)) + '</div></div>' +
        '<div><button class="secondary" data-load="' + escapeHtml(r.name) + '">Load</button> <button class="danger" data-del="' + escapeHtml(r.name) + '">Delete</button></div></div>'
    )
    .join("");
  for (const b of $("recipeList").querySelectorAll("[data-load]")) {
    b.onclick = () => {
      const r = recipeCache.find((x) => x.name === b.dataset.load);
      if (r) fillOps(r.ops[0]);
    };
  }
  for (const b of $("recipeList").querySelectorAll("[data-del]")) {
    b.onclick = async () => {
      await fetch("/api/recipes/" + encodeURIComponent(b.dataset.del), { method: "DELETE" });
      await loadRecipes();
    };
  }
}

function fillOps(op) {
  const type = op.type;
  $("opType").value = type;
  $("opType").dispatchEvent(new Event("change"));
  if (type === "rename") {
    $("fromKey").value = op.from || "";
    $("toKey").value = op.to || "";
  } else {
    $("key").value = op.key || "";
    $("value").value = op.value === undefined ? "" : Array.isArray(op.value) ? JSON.stringify(op.value) : String(op.value);
  }
  showNotice("ok", "Recipe loaded. Click <strong>Preview dry-run</strong> to see what it changes.");
}

$("btnRecipeSave").onclick = async () => {
  const ops = currentOps();
  const err = validateOps(ops);
  if (err) return showNotice("err", err);
  const name = $("recipeName").value.trim();
  const res = await fetch("/api/recipes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, ops }),
  });
  const data = await res.json();
  if (!res.ok) return showNotice(res.status === 402 ? "paywall" : "err", escapeHtml(data.error || "Could not save recipe."));
  $("recipeName").value = "";
  showNotice("ok", "Recipe <strong>" + escapeHtml(name) + "</strong> saved.");
  await loadRecipes();
};

/* ---------- scan / preview / apply ---------- */

function renderKeys(keys) {
  const list = $("keyList");
  const chips = $("keyChips");
  list.innerHTML = "";
  chips.innerHTML = "";
  for (const { key, count } of keys.slice(0, 40)) {
    const opt = document.createElement("option");
    opt.value = key;
    list.appendChild(opt);
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = key + " · " + count;
    chip.title = "Click to fill key";
    chip.style.cursor = "pointer";
    chip.onclick = () => {
      $("key").value = key;
      $("fromKey").value = key;
    };
    chips.appendChild(chip);
  }
}

function renderResults(payload) {
  const { summary, results } = payload;
  let extra = "";
  if (license.edition !== "pro" && summary.filesTouched > license.freeApplyLimit) {
    extra = ' · <span class="warn">Free edition applies to up to ' + license.freeApplyLimit + " files per run — activate Pro to apply all " + summary.filesTouched + "</span>";
  }
  $("summary").innerHTML = 'Files touched: <strong class="ok">' + summary.filesTouched + "</strong> / " + summary.total + " · Changes: <strong>" + summary.changeCount + "</strong>" + extra;
  $("btnApply").disabled = summary.filesTouched === 0;

  const changing = results.filter((r) => r.wouldChange || r.error);
  if (!changing.length) {
    $("results").innerHTML = '<div class="empty">No files would change with this operation.</div>';
    return;
  }

  const rows = changing
    .slice(0, 80)
    .map((r) => {
      if (r.error) {
        return '<tr><td class="mono">' + escapeHtml(r.file) + '</td><td class="err" colspan="2">' + escapeHtml(r.error) + "</td></tr>";
      }
      const detail = (r.changes || [])
        .filter((c) => !c.skipped)
        .map((c) => {
          if (c.op === "rename") {
            return '<div><span class="warn">rename</span> <code>' + escapeHtml(c.key) + "</code> → <code>" + escapeHtml(c.to) + "</code></div>";
          }
          return '<div><span class="warn">' + escapeHtml(c.op) + "</span> <code>" + escapeHtml(c.key) + "</code>: " + fmtVal(c.before) + " → " + fmtVal(c.after) + "</div>";
        })
        .join("");
      return '<tr><td class="mono">' + escapeHtml(r.file) + "</td><td>" + detail + "</td></tr>";
    })
    .join("");

  $("results").innerHTML = '<table><thead><tr><th>File</th><th>Changes</th></tr></thead><tbody>' + rows + "</tbody></table>";
}

async function loadScan() {
  const res = await fetch("/api/scan");
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Scan failed");
  $("rootBadge").textContent = data.root;
  $("rootBadge").title = data.root;
  $("statFiles").textContent = data.fileCount;
  $("statKeys").textContent = data.keys.length;
  $("statMissing").textContent = data.rows.filter((r) => !r.hasFrontmatter).length;
  renderKeys(data.keys);
}

$("opType").addEventListener("change", () => {
  const t = $("opType").value;
  $("fieldsSet").hidden = t === "rename";
  $("fieldsRename").hidden = t !== "rename";
  $("value").hidden = t === "remove" || t === "rename";
  $("value").previousElementSibling && ($("value").previousElementSibling.hidden = $("value").hidden);
});

$("btnRescan").onclick = async () => {
  $("btnRescan").disabled = true;
  try {
    await loadScan();
  } catch (e) {
    showNotice("err", escapeHtml(e.message));
  } finally {
    $("btnRescan").disabled = false;
  }
};

$("btnPreview").onclick = async () => {
  const ops = currentOps();
  const err = validateOps(ops);
  if (err) return showNotice("err", err);
  lastOps = ops;
  clearNotice();
  $("btnPreview").disabled = true;
  try {
    const res = await fetch("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Preview failed");
    if (data.edition) license.edition = data.edition;
    renderResults(data);
  } catch (e) {
    showNotice("err", escapeHtml(e.message));
  } finally {
    $("btnPreview").disabled = false;
  }
};

$("btnApply").onclick = async () => {
  if (!lastOps) return showNotice("err", "Run a preview first.");
  if (!confirm("Apply changes to disk? Backups will be saved under .matterbatch-backup/")) return;
  $("btnApply").disabled = true;
  try {
    const res = await fetch("/api/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops: lastOps }),
    });
    const data = await res.json();
    if (res.status === 402) {
      showNotice("paywall", "<strong>Not applied — Free edition limit.</strong> " + escapeHtml(data.error));
      $("licenseKey").focus();
      return;
    }
    if (!res.ok) throw new Error(data.error || "Apply failed");
    showNotice("ok", "<strong>Applied to " + data.written.length + " file(s).</strong> Backup saved in <code>" + escapeHtml(data.backupDir) + "</code>");
    await loadScan();
    $("results").innerHTML = '<div class="empty ok">Changes applied. Run another preview if needed.</div>';
    $("summary").textContent = "Run a preview to see what would change.";
  } catch (e) {
    showNotice("err", escapeHtml(e.message));
  } finally {
    $("btnApply").disabled = false;
  }
};

loadLicense().catch(() => {});
loadScan().catch((e) => {
  $("rootBadge").textContent = "Scan failed";
  $("results").innerHTML = '<div class="empty err">' + escapeHtml(e.message) + "</div>";
});
