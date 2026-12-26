import {
  REPO_CONFIG,
  STATUS_OPTIONS,
  GROUPS,
  ITEMS,
  SIZE_LEGEND,
  GROUPING_NOTE,
  generateMarkdown,
} from "./data.js?v=4";

const KEY_STORAGE = "er_ccc_sync_key_v2";
const UNSYNCED_STORAGE = "er_ccc_unsynced_v2";
const VIEW_STORAGE = "er_ccc_alignment_view_v1";
const AUTOSAVE_MS = 700;

const state = {
  syncKey: "",
  canWrite: false,
  remote: { updatedAt: "", items: {} },
  unsynced: loadUnsynced(),
  editSeq: {},
  saveTimers: {},
  inFlight: new Set(),
  viewMode: loadViewMode(),
  search: "",
  statusFilter: "all",
  lastSavedAt: "",
};

const el = {
  content: document.getElementById("content"),
  jumpBar: document.getElementById("jump-bar"),
  groupingNote: document.getElementById("grouping-note"),
  sizeLegend: document.getElementById("size-legend"),
  searchInput: document.getElementById("search-input"),
  statusFilter: document.getElementById("status-filter"),
  viewGroup: document.getElementById("view-group"),
  viewNumeric: document.getElementById("view-numeric"),
  statCommented: document.getElementById("stat-commented"),
  statConfirmed: document.getElementById("stat-confirmed"),
  statPartial: document.getElementById("stat-partial"),
  statPendingSync: document.getElementById("stat-pending-sync"),
  syncBanner: document.getElementById("sync-banner"),
  syncBannerText: document.getElementById("sync-banner-text"),
  syncBannerActions: document.getElementById("sync-banner-actions"),
  dockStatus: document.getElementById("dock-status"),
  btnSaveAll: document.getElementById("btn-save-all"),
  btnCopyLink: document.getElementById("btn-copy-link"),
  btnKeySetup: document.getElementById("btn-key-setup"),
  btnReload: document.getElementById("btn-reload"),
  btnExportMd: document.getElementById("btn-export-md"),
  keyDialog: document.getElementById("key-dialog"),
  keyDialogClose: document.getElementById("key-dialog-close"),
  keyInput: document.getElementById("key-input"),
  keyMsg: document.getElementById("key-msg"),
  btnVerifyKey: document.getElementById("btn-verify-key"),
  btnClearKey: document.getElementById("btn-clear-key"),
  toast: document.getElementById("toast"),
};

function esc(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[c]);
}

function formatInline(str) {
  return esc(str).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function nowTaipeiIso() {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 19) + "+08:00";
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return String(iso);
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

let toastTimer = null;
function showToast(message) {
  el.toast.textContent = message;
  el.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove("show"), 3200);
}

function readKeyFromHash() {
  const hash = String(location.hash || "").replace(/^#/, "");
  if (!hash) return "";
  const params = new URLSearchParams(hash);
  return (params.get("key") || "").trim();
}

function getStoredKey() {
  try {
    return (localStorage.getItem(KEY_STORAGE) || "").trim();
  } catch {
    return "";
  }
}

function storeKey(key) {
  try {
    const clean = String(key || "").trim();
    if (clean) localStorage.setItem(KEY_STORAGE, clean);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // Safari private mode fallback: keep in memory & URL hash
  }
}

function loadUnsynced() {
  try {
    const raw = JSON.parse(localStorage.getItem(UNSYNCED_STORAGE) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function persistUnsynced() {
  try {
    if (Object.keys(state.unsynced).length) {
      localStorage.setItem(UNSYNCED_STORAGE, JSON.stringify(state.unsynced));
    } else {
      localStorage.removeItem(UNSYNCED_STORAGE);
    }
  } catch {
    // ignore
  }
}

// 2026-12-26 拆開的合併卡：本機若還有舊代號的草稿，移到拆開後的第一張卡。
// 雲端不認得舊代號，留著會讓整批存檔失敗，文字也沒有卡片可以顯示。
const SPLIT_CARDS = {
  "item-24-26": { to: "item-24-25", badge: "#24–#26" },
  "item-27-28": { to: "item-27", badge: "#27–#28" },
  "item-33-34": { to: "item-33", badge: "#33–#34" },
};

function migrateSplitCardDrafts() {
  let moved = false;
  for (const [oldId, { to, badge }] of Object.entries(SPLIT_CARDS)) {
    const draft = state.unsynced[oldId];
    if (!draft) continue;
    const existing = state.unsynced[to];
    const text = `（原 ${badge} 合併卡的草稿）\n${String(draft.comment || "")}`;
    state.unsynced[to] = {
      ...draft,
      comment: existing && existing.comment ? `${existing.comment}\n${text}` : text,
    };
    delete state.unsynced[oldId];
    moved = true;
  }
  if (moved) persistUnsynced();
}

function loadViewMode() {
  try {
    return localStorage.getItem(VIEW_STORAGE) === "numeric" ? "numeric" : "group";
  } catch {
    return "group";
  }
}

function normalizeEntry(entry) {
  const status =
    entry && STATUS_OPTIONS.some((o) => o.value === entry.status)
      ? entry.status
      : "pending";
  const comment = String((entry && entry.comment) || "");
  const updatedAt = String((entry && entry.updatedAt) || "");
  return { status, comment, updatedAt };
}

function entriesEqual(a, b) {
  const na = normalizeEntry(a);
  const nb = normalizeEntry(b);
  return na.status === nb.status && na.comment === nb.comment;
}

function getEffectiveEntry(itemId) {
  if (state.unsynced[itemId]) return normalizeEntry(state.unsynced[itemId]);
  return normalizeEntry(state.remote.items[itemId]);
}

function getAllEffectiveItems() {
  const out = {};
  for (const item of ITEMS) {
    const entry = getEffectiveEntry(item.id);
    if (entry.comment.trim() || entry.status !== "pending") {
      out[item.id] = entry;
    }
  }
  return out;
}

async function apiFetch(path, options = {}, keyOverride) {
  const key = keyOverride !== undefined ? keyOverride : state.syncKey;
  const headers = { ...(options.headers || {}) };
  if (key) headers["X-Sync-Key"] = key;
  const res = await fetch(`${REPO_CONFIG.apiBaseUrl}${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok || !data || data.ok === false) {
    const err = new Error((data && data.error) || `雲端連線失敗（HTTP ${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setBanner(tone, text, buttonSpec = null) {
  el.syncBanner.className = `sync-banner${tone ? " " + tone : ""}`;
  el.syncBannerText.textContent = text;
  el.syncBannerActions.innerHTML = "";
  if (buttonSpec) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.textContent = buttonSpec.label;
    btn.onclick = buttonSpec.onClick;
    el.syncBannerActions.appendChild(btn);
  }
}

function updateCardBadge(card, itemId, mode, text) {
  if (!card) return;
  const pill = card.querySelector("[data-save-pill]");
  const updatedLabel = card.querySelector("[data-updated-label]");
  if (pill) {
    if (!mode || mode === "idle") {
      pill.hidden = true;
      pill.className = "badge";
    } else {
      pill.hidden = false;
      pill.textContent = text;
      pill.className = `badge badge-sync-${mode}`;
    }
  }
  card.classList.toggle("is-dirty", Boolean(state.unsynced[itemId]));
  if (updatedLabel) {
    const entry = getEffectiveEntry(itemId);
    if (mode === "saving") updatedLabel.textContent = "雲端存檔中…";
    else if (mode === "saved") updatedLabel.textContent = `已存檔：${formatTime(entry.updatedAt)}`;
    else if (mode === "error") updatedLabel.textContent = "暫存本機（待重試）";
    else updatedLabel.textContent = entry.updatedAt ? `已存檔：${formatTime(entry.updatedAt)}` : "尚未填寫";
  }
}

function updateStatsAndStatus() {
  let commented = 0;
  let confirmed = 0;
  let partial = 0;
  const pendingCount = Object.keys(state.unsynced).length;
  const savingCount = state.inFlight.size;

  for (const item of ITEMS) {
    const e = getEffectiveEntry(item.id);
    if (e.comment.trim()) commented += 1;
    if (e.status === "confirmed") confirmed += 1;
    else if (e.status === "partial") partial += 1;
  }

  el.statCommented.textContent = `${commented} / ${ITEMS.length}`;
  el.statConfirmed.textContent = String(confirmed);
  el.statPartial.textContent = String(partial);
  el.statPendingSync.textContent = String(pendingCount);
  el.btnCopyLink.hidden = !state.canWrite;

  const latestTime = state.lastSavedAt || state.remote.updatedAt;
  const timeText = latestTime ? `最後雲端存檔：${formatTime(latestTime)}` : "尚無雲端紀錄";

  if (!state.canWrite) {
    setBanner(
      "warning",
      `目前為唯讀模式（可瀏覽全部內容）。如需在手機或電腦直接填寫並自動存檔，請使用您的專屬編輯連結或輸入金鑰。`,
      { label: "輸入編輯金鑰", onClick: () => openKeyDialog() }
    );
    el.dockStatus.innerHTML = `<strong>唯讀模式</strong> · 請以專屬編輯連結開啟以啟用自動存檔`;
    el.btnSaveAll.textContent = "解鎖編輯";
    el.btnSaveAll.disabled = false;
    return;
  }

  if (savingCount > 0) {
    setBanner("connected", `自動存檔連線中 · 正在寫入雲端（${savingCount} 項）…`);
    el.dockStatus.innerHTML = `<strong>雲端自動存檔中…</strong>`;
    el.btnSaveAll.textContent = "存檔中…";
    el.btnSaveAll.disabled = true;
  } else if (pendingCount > 0) {
    setBanner(
      "warning",
      `尚有 ${pendingCount} 筆變更待寫入雲端（已暫存本機，可立即重試）。`,
      { label: "立即同步", onClick: () => flushAllUnsynced(true) }
    );
    el.dockStatus.innerHTML = `<strong>尚有 ${pendingCount} 筆待同步</strong>（已暫存本機）`;
    el.btnSaveAll.textContent = `立即存檔（${pendingCount}）`;
    el.btnSaveAll.disabled = false;
  } else {
    setBanner(
      "connected",
      `✓ 雲端自動存檔已連線（免登入；停筆 0.7 秒自動寫入雲端，重整不會消失）。${timeText}`
    );
    el.dockStatus.innerHTML = `<strong>✓ 全部已自動存檔至雲端</strong> · ${esc(timeText)}`;
    el.btnSaveAll.textContent = "立即全部存檔";
    el.btnSaveAll.disabled = false;
  }
}

async function saveSingleItem(itemId, { silent = true } = {}) {
  if (!state.canWrite) return false;
  const draft = state.unsynced[itemId];
  if (!draft) return true;

  const seqAtStart = state.editSeq[itemId] || 0;
  state.inFlight.add(itemId);
  const card = document.getElementById(itemId);
  updateCardBadge(card, itemId, "saving", "存檔中…");
  updateStatsAndStatus();

  try {
    const res = await apiFetch("/item", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: itemId,
        status: draft.status,
        comment: draft.comment,
      }),
    });
    const savedEntry = {
      status: res.status,
      comment: res.comment,
      updatedAt: res.updatedAt,
    };
    state.remote.items[itemId] = savedEntry;
    state.remote.updatedAt = res.updatedAt;
    state.lastSavedAt = res.updatedAt;

    if ((state.editSeq[itemId] || 0) === seqAtStart) {
      delete state.unsynced[itemId];
      persistUnsynced();
      state.inFlight.delete(itemId);
      updateCardBadge(document.getElementById(itemId), itemId, "saved", `✓ 已存檔 ${formatTime(res.updatedAt)}`);
      updateStatsAndStatus();
      if (!silent) showToast(`已存檔至雲端（${formatTime(res.updatedAt)}）`);
      return true;
    } else {
      state.inFlight.delete(itemId);
      scheduleItemSave(itemId, 250);
      updateStatsAndStatus();
      return true;
    }
  } catch (err) {
    state.inFlight.delete(itemId);
    updateCardBadge(document.getElementById(itemId), itemId, "error", "待重試");
    updateStatsAndStatus();
    if (!silent) showToast(`存檔失敗：${err.message}`);
    return false;
  }
}

function scheduleItemSave(itemId, delayMs = AUTOSAVE_MS) {
  if (!state.canWrite) return;
  if (state.saveTimers[itemId]) clearTimeout(state.saveTimers[itemId]);
  state.saveTimers[itemId] = setTimeout(() => {
    delete state.saveTimers[itemId];
    saveSingleItem(itemId, { silent: true });
  }, delayMs);
}

async function flushAllUnsynced(showFeedback = false) {
  if (!state.canWrite) {
    openKeyDialog("請先貼入專屬編輯金鑰以啟用雲端存檔。");
    return;
  }
  const ids = Object.keys(state.unsynced);
  if (!ids.length) {
    if (showFeedback) showToast("全部內容皆已同步至雲端。");
    return;
  }

  for (const id of ids) {
    if (state.saveTimers[id]) {
      clearTimeout(state.saveTimers[id]);
      delete state.saveTimers[id];
    }
  }

  const seqSnap = {};
  const payload = ids.map((id) => {
    seqSnap[id] = state.editSeq[id] || 0;
    state.inFlight.add(id);
    updateCardBadge(document.getElementById(id), id, "saving", "存檔中…");
    return {
      id,
      status: state.unsynced[id].status,
      comment: state.unsynced[id].comment,
    };
  });
  updateStatsAndStatus();

  try {
    const res = await apiFetch("/batch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: payload }),
    });
    state.remote.updatedAt = res.updatedAt;
    state.lastSavedAt = res.updatedAt;
    for (const item of payload) {
      state.remote.items[item.id] = {
        status: item.status,
        comment: item.comment,
        updatedAt: res.updatedAt,
      };
      state.inFlight.delete(item.id);
      if ((state.editSeq[item.id] || 0) === seqSnap[item.id]) {
        delete state.unsynced[item.id];
        updateCardBadge(
          document.getElementById(item.id),
          item.id,
          "saved",
          `✓ 已存檔 ${formatTime(res.updatedAt)}`
        );
      } else {
        scheduleItemSave(item.id, 250);
      }
    }
    persistUnsynced();
    updateStatsAndStatus();
    if (showFeedback) showToast(`已將 ${payload.length} 項存檔至雲端。`);
  } catch (err) {
    for (const item of payload) {
      state.inFlight.delete(item.id);
      updateCardBadge(document.getElementById(item.id), item.id, "error", "待重試");
    }
    updateStatsAndStatus();
    if (showFeedback) showToast(`存檔失敗：${err.message}`);
  }
}

function flushWithKeepalive() {
  if (!state.canWrite || !state.syncKey) return;
  const ids = Object.keys(state.unsynced);
  if (!ids.length) return;
  const payload = ids.map((id) => ({
    id,
    status: state.unsynced[id].status,
    comment: state.unsynced[id].comment,
  }));
  try {
    fetch(`${REPO_CONFIG.apiBaseUrl}/batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Sync-Key": state.syncKey,
      },
      body: JSON.stringify({ items: payload }),
      keepalive: true,
    });
  } catch {
    // localStorage backup remains intact for next open
  }
}

function matchesFilters(item) {
  const entry = getEffectiveEntry(item.id);
  const f = state.statusFilter;
  if (f === "empty" && entry.comment.trim()) return false;
  if (f === "filled" && !entry.comment.trim()) return false;
  if (["pending", "partial", "confirmed", "deferred"].includes(f) && entry.status !== f) {
    return false;
  }

  const q = state.search.trim().toLowerCase();
  if (!q) return true;
  const numToken = q.replace(/^#/, "");
  if (/^\d+$/.test(numToken) && item.numbers.includes(Number(numToken))) {
    return true;
  }
  const haystack = [
    item.badge,
    item.heading,
    ...item.originals,
    item.currentState,
    item.target,
    ...item.questions,
    item.correction || "",
    ...item.plan.flatMap((p) => [p.size, ...p.needs, p.why]),
    entry.comment,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function autoSizeTextarea(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(96, textarea.scrollHeight)}px`;
}

function buildItemCard(item) {
  const entry = getEffectiveEntry(item.id);
  const isDirty = Boolean(state.unsynced[item.id]);

  const card = document.createElement("article");
  card.className = `item-card${isDirty ? " is-dirty" : ""}`;
  card.id = item.id;

  const originalsHtml =
    item.originals.length > 1
      ? `<div class="originals-box"><strong>會議原文</strong><ul>${item.originals
          .map((o) => `<li>${formatInline(o)}</li>`)
          .join("")}</ul></div>`
      : "";

  const planHtml = item.plan
    .map(
      (p) => `
      <div class="plan-entry">
        ${item.plan.length > 1 ? `<h5>${esc(p.label)}</h5>` : ""}
        <div class="plan-row"><strong>規模</strong><span>${formatInline(p.size)}</span></div>
        <div class="plan-row"><strong>還缺什麼</strong><ul>${p.needs
          .map((n) => `<li>${formatInline(n)}</li>`)
          .join("")}</ul></div>
        <div class="plan-row"><strong>分組理由</strong><span>${formatInline(p.why)}</span></div>
      </div>`
    )
    .join("");

  const statusOptionsHtml = STATUS_OPTIONS.map(
    (opt) =>
      `<option value="${opt.value}"${entry.status === opt.value ? " selected" : ""}>${esc(opt.label)}</option>`
  ).join("");

  card.innerHTML = `
    <div class="item-head">
      <div class="item-title-wrap">
        <div class="item-badges">
          <span class="badge badge-num">${esc(item.badge)}</span>
          <span class="badge badge-group">第 ${esc(item.group)} 組</span>
          <span class="badge ${isDirty ? "badge-sync-pending" : ""}" data-save-pill ${isDirty ? "" : "hidden"}>${isDirty ? "待同步" : ""}</span>
        </div>
        <h3>${formatInline(item.heading)}</h3>
      </div>
      <select class="status-select status-${esc(entry.status)}" data-status aria-label="${esc(item.badge)} 確認狀態" ${state.canWrite ? "" : "disabled"}>
        ${statusOptionsHtml}
      </select>
    </div>
    ${originalsHtml}
    <div class="plan-box">${planHtml}</div>
    <details class="meta-details">
      <summary>現行實況與暫定目標</summary>
      <div class="meta-body">
        <div class="meta-row"><strong>現行實況：</strong>${formatInline(item.currentState)}</div>
        ${item.correction ? `<div class="meta-row meta-correction"><strong>更正（2026-12-26）：</strong>${formatInline(item.correction)}</div>` : ""}
        <div class="meta-row"><strong>暫定目標：</strong>${formatInline(item.target)}</div>
      </div>
    </details>
    <div class="questions-box">
      <h4>待確認問題</h4>
      <ol>${item.questions.map((q) => `<li>${formatInline(q)}</li>`).join("")}</ol>
    </div>
    <div class="comment-wrap">
      <div class="comment-label-row">
        <label for="comment-${esc(item.id)}">我的 Comment／決議</label>
        <span data-updated-label>${entry.updatedAt ? `已存檔：${esc(formatTime(entry.updatedAt))}` : "尚未填寫"}</span>
      </div>
      <textarea
        id="comment-${esc(item.id)}"
        class="comment-input"
        data-comment
        ${state.canWrite ? "" : "readonly"}
        placeholder="${state.canWrite ? "直接輸入這項的決定或回覆（停筆即自動存檔至雲端）" : "唯讀模式：請由專屬編輯連結開啟即可直接填寫"}"
      ></textarea>
    </div>
  `;

  const statusSel = card.querySelector("[data-status]");
  const textarea = card.querySelector("[data-comment]");

  textarea.value = entry.comment;
  requestAnimationFrame(() => autoSizeTextarea(textarea));

  if (!state.canWrite) {
    textarea.addEventListener("click", () => {
      showToast("目前為唯讀模式，請使用專屬編輯連結或點右上「編輯金鑰」解鎖。");
    });
    return card;
  }

  function recordLocalEdit(immediate = false) {
    state.editSeq[item.id] = (state.editSeq[item.id] || 0) + 1;
    const nextEntry = {
      status: statusSel.value,
      comment: textarea.value,
      updatedAt: nowTaipeiIso(),
    };
    statusSel.className = `status-select status-${nextEntry.status}`;

    if (entriesEqual(nextEntry, state.remote.items[item.id])) {
      delete state.unsynced[item.id];
      persistUnsynced();
      if (state.saveTimers[item.id]) {
        clearTimeout(state.saveTimers[item.id]);
        delete state.saveTimers[item.id];
      }
      updateCardBadge(card, item.id, "idle", "");
      updateStatsAndStatus();
      return;
    }

    state.unsynced[item.id] = nextEntry;
    persistUnsynced();
    updateCardBadge(card, item.id, "pending", "輸入中…");
    updateStatsAndStatus();

    if (immediate) {
      if (state.saveTimers[item.id]) {
        clearTimeout(state.saveTimers[item.id]);
        delete state.saveTimers[item.id];
      }
      saveSingleItem(item.id, { silent: true });
    } else {
      scheduleItemSave(item.id, AUTOSAVE_MS);
    }
  }

  textarea.addEventListener("input", () => {
    autoSizeTextarea(textarea);
    recordLocalEdit(false);
  });
  textarea.addEventListener("blur", () => {
    if (state.unsynced[item.id]) recordLocalEdit(true);
  });
  statusSel.addEventListener("change", () => recordLocalEdit(true));

  return card;
}

function renderJumpBar(filteredItems) {
  el.jumpBar.innerHTML = "";
  const list =
    state.viewMode === "group"
      ? GROUPS.filter((g) => filteredItems.some((i) => i.group === g.id)).map((g) => ({
          targetId: `group-${g.id}`,
          label: `第 ${g.id} 組 ${g.shortTitle}`,
        }))
      : filteredItems.map((item) => ({
          targetId: item.id,
          label: item.badge,
        }));

  for (const chip of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "jump-chip";
    btn.textContent = chip.label;
    btn.onclick = () => {
      const target = document.getElementById(chip.targetId);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    el.jumpBar.appendChild(btn);
  }
}

function renderAll() {
  el.viewGroup.setAttribute("aria-pressed", String(state.viewMode === "group"));
  el.viewNumeric.setAttribute("aria-pressed", String(state.viewMode === "numeric"));

  const filtered = ITEMS.filter(matchesFilters);
  if (state.viewMode === "numeric") {
    filtered.sort((a, b) => a.numbers[0] - b.numbers[0]);
  }

  renderJumpBar(filtered);
  el.content.innerHTML = "";

  if (!filtered.length) {
    el.content.innerHTML =
      '<div class="empty-state">找不到符合目前搜尋或篩選條件的條目。</div>';
    updateStatsAndStatus();
    return;
  }

  if (state.viewMode === "group") {
    for (const g of GROUPS) {
      const groupItems = filtered.filter((item) => item.group === g.id);
      if (!groupItems.length) continue;
      const section = document.createElement("section");
      section.className = "group-section";
      section.id = `group-${g.id}`;
      section.innerHTML = `
        <div class="group-header">
          <h2>${esc(g.title)}</h2>
          <p>${formatInline(g.rule)}</p>
        </div>
      `;
      const list = document.createElement("div");
      list.className = "card-list";
      let currentSection = "";
      for (const item of groupItems) {
        if (item.section && item.section !== currentSection) {
          currentSection = item.section;
          const sub = document.createElement("h3");
          sub.className = "section-title";
          sub.textContent = g.sections.find((s) => s.id === currentSection).title;
          list.appendChild(sub);
        }
        list.appendChild(buildItemCard(item));
      }
      section.appendChild(list);
      el.content.appendChild(section);
    }
  } else {
    const list = document.createElement("div");
    list.className = "card-list";
    for (const item of filtered) list.appendChild(buildItemCard(item));
    el.content.appendChild(list);
  }

  updateStatsAndStatus();
}

async function initSyncAndLoad() {
  const hashKey = readKeyFromHash();
  const storedKey = getStoredKey();
  const candidate = hashKey || storedKey;
  state.syncKey = candidate;
  if (hashKey) storeKey(hashKey);

  try {
    const [authRes, stateRes] = await Promise.all([
      candidate
        ? apiFetch("/auth/check", {}, candidate).catch(() => ({ canWrite: false }))
        : Promise.resolve({ canWrite: false }),
      apiFetch("/state", {}, ""),
    ]);

    state.canWrite = Boolean(authRes && authRes.canWrite);
    state.remote = {
      updatedAt: String(stateRes.updatedAt || ""),
      items: stateRes.items && typeof stateRes.items === "object" ? stateRes.items : {},
    };

    for (const id of Object.keys(state.unsynced)) {
      if (entriesEqual(state.unsynced[id], state.remote.items[id])) {
        delete state.unsynced[id];
      }
    }
    persistUnsynced();
    renderAll();

    if (state.canWrite && Object.keys(state.unsynced).length > 0) {
      flushAllUnsynced(false);
    }
  } catch (err) {
    try {
      const res = await fetch(`./comments.json?t=${Date.now()}`, { cache: "no-store" });
      if (res.ok) {
        const fallback = await res.json();
        state.remote = {
          updatedAt: String(fallback.updatedAt || ""),
          items: fallback.items || {},
        };
      }
    } catch {
      // ignore
    }
    renderAll();
    setBanner("error", `無法連線雲端自動存檔服務（${err.message}），目前僅顯示暫存內容。`);
  }
}

function downloadMarkdown() {
  const effective = getAllEffectiveItems();
  const nowIso = nowTaipeiIso();
  const md = generateMarkdown(effective, { updatedAt: nowIso });
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `requirements_alignment_38_${nowIso.slice(0, 10)}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast("已下載完整 Markdown 校對表。");
}

function openKeyDialog(hint = "") {
  el.keyInput.value = state.syncKey || "";
  el.keyMsg.textContent = hint;
  el.keyMsg.className = "modal-msg";
  el.keyDialog.showModal();
}

async function verifyAndSaveKey() {
  const candidate = el.keyInput.value.trim();
  if (!candidate) {
    el.keyMsg.textContent = "請先貼上編輯金鑰。";
    el.keyMsg.className = "modal-msg err";
    return;
  }
  el.btnVerifyKey.disabled = true;
  el.keyMsg.textContent = "驗證金鑰中…";
  el.keyMsg.className = "modal-msg";
  try {
    const res = await apiFetch("/auth/check", {}, candidate);
    if (!res.canWrite) {
      throw new Error("金鑰不正確，請確認是否完整複製。");
    }
    state.syncKey = candidate;
    state.canWrite = true;
    storeKey(candidate);
    el.keyMsg.textContent = "驗證成功，已啟用雲端自動存檔。";
    el.keyMsg.className = "modal-msg ok";
    renderAll();
    if (Object.keys(state.unsynced).length > 0) flushAllUnsynced(false);
    setTimeout(() => el.keyDialog.close(), 500);
    showToast("已啟用雲端自動存檔。");
  } catch (err) {
    el.keyMsg.textContent = err.message;
    el.keyMsg.className = "modal-msg err";
  } finally {
    el.btnVerifyKey.disabled = false;
  }
}

el.searchInput.addEventListener("input", () => {
  state.search = el.searchInput.value;
  renderAll();
});

el.statusFilter.addEventListener("change", () => {
  state.statusFilter = el.statusFilter.value;
  renderAll();
});

el.viewGroup.addEventListener("click", () => {
  state.viewMode = "group";
  try {
    localStorage.setItem(VIEW_STORAGE, "group");
  } catch {}
  renderAll();
});

el.viewNumeric.addEventListener("click", () => {
  state.viewMode = "numeric";
  try {
    localStorage.setItem(VIEW_STORAGE, "numeric");
  } catch {}
  renderAll();
});

el.btnSaveAll.addEventListener("click", () => flushAllUnsynced(true));
el.btnExportMd.addEventListener("click", downloadMarkdown);
el.btnReload.addEventListener("click", async () => {
  await initSyncAndLoad();
  showToast("已重新載入雲端最新資料。");
});
el.btnCopyLink.addEventListener("click", async () => {
  if (!state.syncKey) return;
  const shareUrl = `${REPO_CONFIG.siteUrl}#key=${encodeURIComponent(state.syncKey)}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast("已複製專屬編輯連結（傳到手機開啟一次即自動記住）。");
  } catch {
    prompt("請複製以下專屬編輯連結：", shareUrl);
  }
});
el.btnKeySetup.addEventListener("click", () => openKeyDialog());
el.keyDialogClose.addEventListener("click", () => el.keyDialog.close());
el.keyDialog.addEventListener("click", (ev) => {
  if (ev.target === el.keyDialog) el.keyDialog.close();
});
el.btnVerifyKey.addEventListener("click", verifyAndSaveKey);
el.btnClearKey.addEventListener("click", () => {
  state.syncKey = "";
  state.canWrite = false;
  storeKey("");
  if (readKeyFromHash()) {
    history.replaceState(null, "", location.pathname + location.search);
  }
  el.keyInput.value = "";
  el.keyMsg.textContent = "已切換回唯讀模式。";
  el.keyMsg.className = "modal-msg ok";
  renderAll();
});

window.addEventListener("online", () => {
  if (state.canWrite && Object.keys(state.unsynced).length > 0) {
    flushAllUnsynced(false);
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushWithKeepalive();
});

window.addEventListener("pagehide", flushWithKeepalive);

// 快取到舊版 index.html 時沒有這兩個元素，不可因此中斷載入
if (el.groupingNote) el.groupingNote.textContent = GROUPING_NOTE;
if (el.sizeLegend) {
  el.sizeLegend.innerHTML = SIZE_LEGEND.map(
    (s) => `<li><strong>${esc(s.size)}</strong>${esc(s.text)}</li>`
  ).join("");
}
migrateSplitCardDrafts();

initSyncAndLoad();
