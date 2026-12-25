import {
  REPO_CONFIG,
  STATUS_OPTIONS,
  GROUPS,
  ITEMS,
  generateMarkdown,
  generateCommentsSummaryMarkdown,
} from "./data.js";

const DRAFT_STORAGE_KEY = "er_ccc_alignment_drafts_v1";
const TOKEN_STORAGE_KEY = "er_ccc_alignment_gh_token_v1";
const VIEW_STORAGE_KEY = "er_ccc_alignment_view_v1";

const state = {
  remote: { updatedAt: "", items: {} },
  loadedRemoteAt: "",
  drafts: loadDrafts(),
  viewMode: loadViewMode(),
  search: "",
  statusFilter: "all",
  isSaving: false,
  lastCommitSha: "",
};

const el = {
  content: document.getElementById("content"),
  jumpBar: document.getElementById("jump-bar"),
  searchInput: document.getElementById("search-input"),
  statusFilter: document.getElementById("status-filter"),
  viewGroup: document.getElementById("view-group"),
  viewNumeric: document.getElementById("view-numeric"),
  statCommented: document.getElementById("stat-commented"),
  statConfirmed: document.getElementById("stat-confirmed"),
  statPartial: document.getElementById("stat-partial"),
  statDirty: document.getElementById("stat-dirty"),
  syncBanner: document.getElementById("sync-banner"),
  syncBannerText: document.getElementById("sync-banner-text"),
  syncBannerActions: document.getElementById("sync-banner-actions"),
  dockStatus: document.getElementById("dock-status"),
  btnSaveGh: document.getElementById("btn-save-gh"),
  btnIssueFallback: document.getElementById("btn-issue-fallback"),
  btnSetupGh: document.getElementById("btn-setup-gh"),
  btnReload: document.getElementById("btn-reload"),
  btnExportMd: document.getElementById("btn-export-md"),
  tokenDialog: document.getElementById("token-dialog"),
  tokenDialogClose: document.getElementById("token-dialog-close"),
  tokenInput: document.getElementById("token-input"),
  tokenMsg: document.getElementById("token-msg"),
  btnVerifyToken: document.getElementById("btn-verify-token"),
  btnClearToken: document.getElementById("btn-clear-token"),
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
  const now = new Date();
  const offsetMin = 8 * 60;
  const shifted = new Date(now.getTime() + offsetMin * 60 * 1000);
  return shifted.toISOString().slice(0, 19) + "+08:00";
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return String(iso);
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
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
  toastTimer = setTimeout(() => el.toast.classList.remove("show"), 3600);
}

function getToken() {
  try {
    return (localStorage.getItem(TOKEN_STORAGE_KEY) || "").trim();
  } catch {
    return "";
  }
}

function setToken(token) {
  try {
    const clean = String(token || "").trim();
    if (clean) localStorage.setItem(TOKEN_STORAGE_KEY, clean);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function loadDrafts() {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFT_STORAGE_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function persistDrafts() {
  try {
    if (Object.keys(state.drafts).length) {
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(state.drafts));
    } else {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function loadViewMode() {
  try {
    const saved = localStorage.getItem(VIEW_STORAGE_KEY);
    return saved === "numeric" ? "numeric" : "group";
  } catch {
    return "group";
  }
}

function decodeBase64Utf8(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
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
  return na.status === nb.status && na.comment.trim() === nb.comment.trim();
}

function getEffectiveEntry(itemId) {
  if (state.drafts[itemId]) return normalizeEntry(state.drafts[itemId]);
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

function pruneIdenticalDrafts() {
  let changed = false;
  for (const id of Object.keys(state.drafts)) {
    if (entriesEqual(state.drafts[id], state.remote.items[id])) {
      delete state.drafts[id];
      changed = true;
    }
  }
  if (changed) persistDrafts();
}

async function ghFetch(path, options = {}, tokenOverride) {
  const token = tokenOverride !== undefined ? tokenOverride : getToken();
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const err = new Error(
      (json && json.message) || `GitHub API 失敗（HTTP ${res.status}）`
    );
    err.status = res.status;
    err.data = json;
    throw err;
  }
  return json;
}

async function fetchRemoteCommentsFromApi(token) {
  const { owner, repo, branch } = REPO_CONFIG;
  const data = await ghFetch(
    `/repos/${owner}/${repo}/contents/comments.json?ref=${encodeURIComponent(branch)}`,
    {},
    token
  );
  const parsed = JSON.parse(decodeBase64Utf8(data.content));
  return {
    updatedAt: String(parsed.updatedAt || ""),
    items: parsed.items && typeof parsed.items === "object" ? parsed.items : {},
  };
}

async function loadRemoteComments() {
  const token = getToken();
  try {
    let loaded;
    if (token) {
      try {
        loaded = await fetchRemoteCommentsFromApi(token);
      } catch {
        const res = await fetch(`./comments.json?t=${Date.now()}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const parsed = await res.json();
        loaded = {
          updatedAt: String(parsed.updatedAt || ""),
          items: parsed.items && typeof parsed.items === "object" ? parsed.items : {},
        };
      }
    } else {
      const res = await fetch(`./comments.json?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = await res.json();
      loaded = {
        updatedAt: String(parsed.updatedAt || ""),
        items: parsed.items && typeof parsed.items === "object" ? parsed.items : {},
      };
    }
    state.remote = loaded;
    state.loadedRemoteAt = loaded.updatedAt || "";
    pruneIdenticalDrafts();
    renderAll();
  } catch (err) {
    setBanner(
      "error",
      `無法載入遠端 comments.json（${err.message}），目前僅顯示本機草稿。`
    );
    renderAll();
  }
}

function setBanner(tone, text, showDiscard = false) {
  el.syncBanner.className = `sync-banner${tone ? " " + tone : ""}`;
  el.syncBannerText.textContent = text;
  el.syncBannerActions.innerHTML = "";
  if (showDiscard) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm";
    btn.textContent = "捨棄本機未同步草稿";
    btn.onclick = () => {
      if (!confirm("確定捨棄本機尚未同步的草稿，改以 GitHub 遠端版本為準？")) return;
      state.drafts = {};
      persistDrafts();
      renderAll();
      showToast("已還原為 GitHub 遠端版本。");
    };
    el.syncBannerActions.appendChild(btn);
  }
}

function updateStatsAndStatus() {
  let commented = 0;
  let confirmed = 0;
  let partial = 0;
  const dirtyCount = Object.keys(state.drafts).length;

  for (const item of ITEMS) {
    const e = getEffectiveEntry(item.id);
    if (e.comment.trim()) commented += 1;
    if (e.status === "confirmed") confirmed += 1;
    else if (e.status === "partial") partial += 1;
  }

  el.statCommented.textContent = `${commented} / ${ITEMS.length}`;
  el.statConfirmed.textContent = String(confirmed);
  el.statPartial.textContent = String(partial);
  el.statDirty.textContent = String(dirtyCount);

  const hasToken = Boolean(getToken());
  const remoteTime = state.remote.updatedAt
    ? `遠端最後存檔：${formatTime(state.remote.updatedAt)}`
    : "尚無遠端存檔時間";

  if (dirtyCount > 0) {
    setBanner(
      "warning",
      `本機有 ${dirtyCount} 筆修改尚未同步至 GitHub（已自動暫存於瀏覽器）。${remoteTime}`,
      true
    );
  } else if (hasToken) {
    setBanner(
      "connected",
      `已連線 GitHub 自動存檔（${REPO_CONFIG.owner}/${REPO_CONFIG.repo}）。${remoteTime}`
    );
  } else {
    setBanner(
      "",
      `尚未設定 GitHub Token：您現在即可自由填寫（自動暫存本機），寫完可點右上「GitHub 存檔設定」直接寫回 repo，或用下方「免 Token 存成 GitHub Issue」。${remoteTime}`
    );
  }

  if (state.isSaving) {
    el.dockStatus.innerHTML = "<strong>存檔至 GitHub 中…</strong> 請稍候，尚未完成前請勿關閉視窗。";
  } else if (dirtyCount > 0) {
    el.dockStatus.innerHTML = `<strong>尚有 ${dirtyCount} 筆未同步變更</strong>（本機草稿已自動保存）`;
  } else if (state.lastCommitSha) {
    el.dockStatus.innerHTML = `<strong>已同步至 GitHub</strong>（commit <code>${esc(state.lastCommitSha.slice(0, 7))}</code> · ${esc(formatTime(state.remote.updatedAt))}）`;
  } else {
    el.dockStatus.innerHTML = `<strong>目前無未同步變更</strong> · ${esc(remoteTime)}`;
  }

  el.btnSaveGh.disabled = state.isSaving;
  el.btnSaveGh.textContent = state.isSaving
    ? "存檔中…"
    : dirtyCount > 0
      ? `存檔至 GitHub（${dirtyCount}）`
      : "存檔至 GitHub";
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
    entry.comment,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function autoSizeTextarea(textarea) {
  textarea.style.height = "auto";
  textarea.style.height = `${Math.max(92, textarea.scrollHeight)}px`;
}

function buildItemCard(item) {
  const entry = getEffectiveEntry(item.id);
  const isDirty = Boolean(state.drafts[item.id]);

  const card = document.createElement("article");
  card.className = `item-card${isDirty ? " is-dirty" : ""}`;
  card.id = item.id;

  const originalsHtml =
    item.originals.length > 1
      ? `<div class="originals-box"><strong>會議原文</strong><ul>${item.originals
          .map((o) => `<li>${formatInline(o)}</li>`)
          .join("")}</ul></div>`
      : "";

  const statusOptionsHtml = STATUS_OPTIONS.map(
    (opt) =>
      `<option value="${opt.value}"${entry.status === opt.value ? " selected" : ""}>${esc(opt.label)}</option>`
  ).join("");

  card.innerHTML = `
    <div class="item-head">
      <div class="item-title-wrap">
        <div class="item-badges">
          <span class="badge badge-num">${esc(item.badge)}</span>
          <span class="badge badge-group">分組 ${esc(item.group)}</span>
          <span class="badge badge-dirty" data-dirty-badge ${isDirty ? "" : "hidden"}>尚未同步</span>
        </div>
        <h3>${formatInline(item.heading)}</h3>
      </div>
      <select class="status-select status-${esc(entry.status)}" data-status aria-label="${esc(item.badge)} 確認狀態">
        ${statusOptionsHtml}
      </select>
    </div>
    ${originalsHtml}
    <details class="meta-details">
      <summary>現行實況與暫定目標</summary>
      <div class="meta-body">
        <div class="meta-row"><strong>現行實況：</strong>${formatInline(item.currentState)}</div>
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
        <span data-updated-label>${entry.updatedAt ? `更新：${esc(formatTime(entry.updatedAt))}` : "尚未填寫"}</span>
      </div>
      <textarea
        id="comment-${esc(item.id)}"
        class="comment-input"
        data-comment
        placeholder="在此輸入這項的決定、規格補充或對上述問題的回覆（如：1. ... 2. ...）"
      ></textarea>
    </div>
  `;

  const statusSel = card.querySelector("[data-status]");
  const textarea = card.querySelector("[data-comment]");
  const dirtyBadge = card.querySelector("[data-dirty-badge]");
  const updatedLabel = card.querySelector("[data-updated-label]");

  textarea.value = entry.comment;
  requestAnimationFrame(() => autoSizeTextarea(textarea));

  function handleChange() {
    const nextEntry = {
      status: statusSel.value,
      comment: textarea.value,
      updatedAt: nowTaipeiIso(),
    };
    statusSel.className = `status-select status-${nextEntry.status}`;
    if (entriesEqual(nextEntry, state.remote.items[item.id])) {
      delete state.drafts[item.id];
      card.classList.remove("is-dirty");
      dirtyBadge.hidden = true;
      const remoteUpdated = (state.remote.items[item.id] || {}).updatedAt || "";
      updatedLabel.textContent = remoteUpdated
        ? `更新：${formatTime(remoteUpdated)}`
        : "尚未填寫";
    } else {
      state.drafts[item.id] = nextEntry;
      card.classList.add("is-dirty");
      dirtyBadge.hidden = false;
      updatedLabel.textContent = `本機草稿：${formatTime(nextEntry.updatedAt)}`;
    }
    persistDrafts();
    updateStatsAndStatus();
  }

  textarea.addEventListener("input", () => {
    autoSizeTextarea(textarea);
    handleChange();
  });
  statusSel.addEventListener("change", handleChange);

  return card;
}

function renderJumpBar(filteredItems) {
  el.jumpBar.innerHTML = "";
  if (state.viewMode === "group") {
    for (const g of GROUPS) {
      const count = filteredItems.filter((i) => i.group === g.id).length;
      if (!count) continue;
      const a = document.createElement("a");
      a.className = "jump-chip";
      a.href = `#group-${g.id}`;
      a.textContent = `${g.id}（${g.numbersLabel}）`;
      el.jumpBar.appendChild(a);
    }
  } else {
    for (const item of filteredItems) {
      const a = document.createElement("a");
      a.className = "jump-chip";
      a.href = `#${item.id}`;
      a.textContent = item.badge;
      el.jumpBar.appendChild(a);
    }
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
          <p>現行專案基礎：${formatInline(g.baseline)}</p>
        </div>
      `;
      const list = document.createElement("div");
      list.className = "card-list";
      for (const item of groupItems) list.appendChild(buildItemCard(item));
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

async function saveToGitHub() {
  if (state.isSaving) return;
  const token = getToken();
  if (!token) {
    openTokenDialog("請先貼入 GitHub Fine-grained Token，才能直接寫回 repo。");
    return;
  }

  const dirtyIds = Object.keys(state.drafts);
  if (!dirtyIds.length) {
    showToast("目前沒有未同步的變更。");
    return;
  }

  state.isSaving = true;
  updateStatsAndStatus();

  try {
    const { owner, repo, branch } = REPO_CONFIG;
    const latestRemote = await fetchRemoteCommentsFromApi(token);

    const conflicts = dirtyIds.filter((id) => {
      const remoteEntry = latestRemote.items[id];
      const prevEntry = state.remote.items[id];
      if (!remoteEntry) return false;
      if (!prevEntry) return Boolean(remoteEntry.comment || remoteEntry.status !== "pending");
      return (
        remoteEntry.updatedAt &&
        remoteEntry.updatedAt !== prevEntry.updatedAt &&
        !entriesEqual(remoteEntry, prevEntry)
      );
    });

    if (conflicts.length) {
      const labels = conflicts
        .map((id) => (ITEMS.find((x) => x.id === id) || {}).badge || id)
        .join("、");
      const proceed = confirm(
        `偵測到遠端已有更新（${labels}）。按「確定」將以您目前的內容覆蓋這些項目；按「取消」則中止存檔。`
      );
      if (!proceed) {
        state.isSaving = false;
        updateStatsAndStatus();
        return;
      }
    }

    const nowIso = nowTaipeiIso();
    const mergedItems = {};
    for (const item of ITEMS) {
      const source = Object.prototype.hasOwnProperty.call(state.drafts, item.id)
        ? state.drafts[item.id]
        : latestRemote.items[item.id];
      if (!source) continue;
      const norm = normalizeEntry(source);
      if (norm.comment.trim() || norm.status !== "pending") {
        mergedItems[item.id] = {
          status: norm.status,
          comment: norm.comment.trim(),
          updatedAt: norm.updatedAt || nowIso,
        };
      }
    }

    const nextCommentsPayload = {
      schemaVersion: 1,
      updatedAt: nowIso,
      items: mergedItems,
    };
    const commentsJsonText = JSON.stringify(nextCommentsPayload, null, 2) + "\n";
    const markdownText = generateMarkdown(mergedItems, { updatedAt: nowIso });

    const refData = await ghFetch(
      `/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
      {},
      token
    );
    const headSha = refData.object.sha;

    const commitData = await ghFetch(
      `/repos/${owner}/${repo}/git/commits/${headSha}`,
      {},
      token
    );
    const baseTreeSha = commitData.tree.sha;

    const [jsonBlob, mdBlob] = await Promise.all([
      ghFetch(
        `/repos/${owner}/${repo}/git/blobs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: commentsJsonText, encoding: "utf-8" }),
        },
        token
      ),
      ghFetch(
        `/repos/${owner}/${repo}/git/blobs`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: markdownText, encoding: "utf-8" }),
        },
        token
      ),
    ]);

    const treeData = await ghFetch(
      `/repos/${owner}/${repo}/git/trees`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          base_tree: baseTreeSha,
          tree: [
            {
              path: "comments.json",
              mode: "100644",
              type: "blob",
              sha: jsonBlob.sha,
            },
            {
              path: "requirements_alignment_38.md",
              mode: "100644",
              type: "blob",
              sha: mdBlob.sha,
            },
          ],
        }),
      },
      token
    );

    const changedBadges = dirtyIds
      .map((id) => (ITEMS.find((x) => x.id === id) || {}).badge || id)
      .slice(0, 8)
      .join(", ");
    const commitMsg = `Update alignment comments (${changedBadges}${dirtyIds.length > 8 ? ` +${dirtyIds.length - 8}` : ""})`;

    const newCommit = await ghFetch(
      `/repos/${owner}/${repo}/git/commits`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: commitMsg,
          tree: treeData.sha,
          parents: [headSha],
        }),
      },
      token
    );

    await ghFetch(
      `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sha: newCommit.sha, force: false }),
      },
      token
    );

    state.remote = { updatedAt: nowIso, items: mergedItems };
    state.loadedRemoteAt = nowIso;
    state.drafts = {};
    state.lastCommitSha = newCommit.sha;
    persistDrafts();
    state.isSaving = false;
    renderAll();
    showToast(`已存檔至 GitHub（commit ${newCommit.sha.slice(0, 7)}）`);
  } catch (err) {
    state.isSaving = false;
    updateStatsAndStatus();
    let msg = err.message || "未知錯誤";
    if (err.status === 401) msg = "GitHub Token 無效或已過期，請重新設定 Token。";
    else if (err.status === 403)
      msg = "Token 權限不足，請確認已開啟 er-ccc-alignment-38 的 Contents: Read and write。";
    else if (err.status === 422 || err.status === 409)
      msg = "遠端分支有同時更新，請再按一次「存檔至 GitHub」重試。";
    setBanner("error", `存檔失敗：${msg}（您的輸入仍安全保存在本機草稿）`, true);
    showToast(`存檔失敗：${msg}`);
  }
}

async function openIssueFallback() {
  const effective = getAllEffectiveItems();
  const nowIso = nowTaipeiIso();
  const summary = generateCommentsSummaryMarkdown(effective, { updatedAt: nowIso });
  let copied = false;
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(summary);
      copied = true;
    }
  } catch {
    copied = false;
  }

  const title = `38 項需求校對 Comment 彙整（${nowIso.slice(0, 10)}）`;
  const baseUrl = `https://github.com/${REPO_CONFIG.owner}/${REPO_CONFIG.repo}/issues/new`;
  const params = new URLSearchParams({ title });
  const encodedBody = encodeURIComponent(summary);
  if (encodedBody.length < 5500) {
    params.set("body", summary);
    showToast(
      copied
        ? "已開啟 GitHub Issue（內容已自動預填並複製到剪貼簿），按下 Submit 即可存檔。"
        : "已開啟 GitHub Issue 並預填全部 Comment，按下 Submit 即可存檔。"
    );
  } else {
    params.set(
      "body",
      copied
        ? "（因字數較長，完整 Markdown 已自動複製到您的剪貼簿，請直接按貼上後送出。）"
        : "（因字數較長，請先點「下載 Markdown」並將內容貼入此處後送出。）"
    );
    showToast("內容較長，已複製至剪貼簿；請在開啟的 GitHub Issue 頁直接貼上並送出。");
  }
  window.open(`${baseUrl}?${params.toString()}`, "_blank", "noopener");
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

function openTokenDialog(hint = "") {
  el.tokenInput.value = getToken();
  el.tokenMsg.textContent = hint;
  el.tokenMsg.className = "modal-msg";
  el.tokenDialog.showModal();
}

async function verifyAndSaveToken() {
  const raw = el.tokenInput.value.trim();
  if (!raw) {
    el.tokenMsg.textContent = "請先貼上 Token。";
    el.tokenMsg.className = "modal-msg err";
    return;
  }
  el.btnVerifyToken.disabled = true;
  el.tokenMsg.textContent = "正在驗證 Token 權限…";
  el.tokenMsg.className = "modal-msg";

  try {
    const { owner, repo } = REPO_CONFIG;
    const repoInfo = await ghFetch(`/repos/${owner}/${repo}`, {}, raw);
    const canPush = Boolean(repoInfo.permissions && repoInfo.permissions.push);
    if (!canPush) {
      throw new Error("此 Token 沒有寫入權限，請確認 Contents 設為 Read and write。");
    }
    setToken(raw);
    el.tokenMsg.textContent = "驗證成功，已保存至本機瀏覽器。";
    el.tokenMsg.className = "modal-msg ok";
    await loadRemoteComments();
    setTimeout(() => el.tokenDialog.close(), 600);
    showToast("GitHub 存檔連線已就緒。");
  } catch (err) {
    el.tokenMsg.textContent = `驗證失敗：${err.message}`;
    el.tokenMsg.className = "modal-msg err";
  } finally {
    el.btnVerifyToken.disabled = false;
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
    localStorage.setItem(VIEW_STORAGE_KEY, "group");
  } catch {}
  renderAll();
});

el.viewNumeric.addEventListener("click", () => {
  state.viewMode = "numeric";
  try {
    localStorage.setItem(VIEW_STORAGE_KEY, "numeric");
  } catch {}
  renderAll();
});

el.btnSaveGh.addEventListener("click", saveToGitHub);
el.btnIssueFallback.addEventListener("click", openIssueFallback);
el.btnExportMd.addEventListener("click", downloadMarkdown);
el.btnReload.addEventListener("click", async () => {
  await loadRemoteComments();
  showToast("已重新載入 GitHub 遠端資料。");
});
el.btnSetupGh.addEventListener("click", () => openTokenDialog());
el.tokenDialogClose.addEventListener("click", () => el.tokenDialog.close());
el.tokenDialog.addEventListener("click", (ev) => {
  if (ev.target === el.tokenDialog) el.tokenDialog.close();
});
el.btnVerifyToken.addEventListener("click", verifyAndSaveToken);
el.btnClearToken.addEventListener("click", () => {
  setToken("");
  el.tokenInput.value = "";
  el.tokenMsg.textContent = "已清除本機瀏覽器中的 Token。";
  el.tokenMsg.className = "modal-msg ok";
  updateStatsAndStatus();
});

window.addEventListener("beforeunload", (ev) => {
  if (Object.keys(state.drafts).length > 0) {
    ev.preventDefault();
    ev.returnValue = "";
  }
});

loadRemoteComments();
