const STORAGE_KEY = "protectedShows";
const ACTIVE_SHOWS_KEY = "activeProtectedShows";
const SHOW_THUMBNAILS_KEY = "showThumbnails";
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w92";
const DEBUG = false;

const inputEl = document.getElementById("showInput");
const addBtn = document.getElementById("addBtn");
const listEl = document.getElementById("showList");
const emptyEl = document.getElementById("emptyState");
const metricsTextEl = document.getElementById("metricsText");
const suggestionsEl = document.getElementById("suggestions");
const pauseAllBtn = document.getElementById("pauseAllBtn");
const enableAllBtn = document.getElementById("enableAllBtn");
const warningEl = document.getElementById("protectionWarning");
const warningTextEl = document.getElementById("protectionWarningText");
const openSettingsBtn = document.getElementById("openSettingsBtn");

let searchDebounce = null;
let latestSearchToken = 0;
let selectedSuggestion = null;
let showThumbnails = {};
let activeShowMap = {};
/** Shows currently waiting on background keyword / graph sync */
const pendingKeywordSync = new Set();
/** Shows whose last story graph build failed */
const failedKeywordSync = new Set();

function debugLog(message, payload) {
  if (!DEBUG) return;
  if (payload !== undefined) console.info(message, payload);
  else console.info(message);
}

function refIdForShow(show) {
  let h = 0;
  const text = String(show || "");
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) - h + text.charCodeAt(i)) | 0;
  }
  const hex = (Math.abs(h) & 0xffff).toString(16).toUpperCase().padStart(4, "0");
  return `REF-0x${hex}`;
}

function posterUrlFromPath(path) {
  const normalized = String(path || "").trim();
  if (!normalized) return "";
  return `${TMDB_IMAGE_BASE}${normalized.startsWith("/") ? normalized : `/${normalized}`}`;
}

function hasValidTmdbSelection(sel) {
  return Boolean(
    sel &&
      sel.id != null &&
      sel.mediaType &&
      typeof sel.title === "string" &&
      sel.title.trim().length > 0
  );
}

function syncAddButtonState() {
  const canAdd = hasValidTmdbSelection(selectedSuggestion);
  addBtn.disabled = !canAdd;
  addBtn.setAttribute("aria-disabled", canAdd ? "false" : "true");
}

function fillPosterImg(img, url, showName = "") {
  img.alt = showName ? `${showName} poster` : "";
  const showEmpty = () => {
    img.removeAttribute("src");
    img.classList.add("poster--empty");
  };
  img.classList.remove("poster--empty");
  if (!url) {
    showEmpty();
    return;
  }
  img.src = url;
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.onerror = showEmpty;
}

function saveThumbnails() {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [SHOW_THUMBNAILS_KEY]: showThumbnails }, resolve);
  });
}

function isShowActive(showName) {
  return activeShowMap[showName] !== false;
}

function saveSyncState(shows) {
  return new Promise((resolve) => {
    chrome.storage.sync.set(
      {
        [STORAGE_KEY]: shows,
        [ACTIVE_SHOWS_KEY]: activeShowMap,
      },
      resolve
    );
  });
}

function loadSyncState() {
  return new Promise((resolve) => {
    chrome.storage.sync.get([STORAGE_KEY, ACTIVE_SHOWS_KEY], (result) => {
      const shows = result[STORAGE_KEY] || [];
      activeShowMap = result[ACTIVE_SHOWS_KEY] || {};
      resolve(shows);
    });
  });
}

function loadThumbnails() {
  return new Promise((resolve) => {
    chrome.storage.local.get([SHOW_THUMBNAILS_KEY], (result) => {
      showThumbnails = result[SHOW_THUMBNAILS_KEY] || {};
      resolve(showThumbnails);
    });
  });
}

let clapperPatternSeq = 0;

/**
 * The arm has square bottom corners and the body square top corners, so at rest
 * the two outlines meet as one straight seam instead of crossing arcs. Rounding
 * only happens on the outer edges, which keeps the closed board reading as a
 * single rounded slate. Hinge sits at 4,11 — the shared origin for the pattern,
 * the arm rotation, and the pivot dot.
 */
const CLAPPER_ARM_PATH = "M4 11V7.8A1.8 1.8 0 0 1 5.8 6h18.4A1.8 1.8 0 0 1 26 7.8V11z";
const CLAPPER_BODY_PATH = "M4 11h22v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z";

function clapperboardToggleUi() {
  const uid = ++clapperPatternSeq;
  const stripeId = `pa-stripes-${uid}`;
  const armClipId = `pa-arm-clip-${uid}`;
  const wrap = document.createElement("span");
  wrap.className = "pa-clapper-ui";
  wrap.innerHTML = `
    <svg width="30" height="30" viewBox="0 0 30 30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">
      <defs>
        <pattern
          id="${stripeId}"
          patternUnits="userSpaceOnUse"
          width="3.2"
          height="3.2"
          patternTransform="rotate(-45 4 11)"
        >
          <rect width="1.6" height="3.2" fill="currentColor" />
        </pattern>
        <clipPath id="${armClipId}">
          <path d="${CLAPPER_ARM_PATH}" />
        </clipPath>
      </defs>
      <g class="pa-clapper-body">
        <path class="pa-clapper-body-fill" d="${CLAPPER_BODY_PATH}" fill="currentColor" stroke="none" />
        <path d="${CLAPPER_BODY_PATH}" />
      </g>
      <g class="pa-clapper-arm">
        <path d="${CLAPPER_ARM_PATH}" fill="currentColor" fill-opacity="0.16" stroke="none" />
        <rect
          x="4"
          y="6"
          width="22"
          height="5"
          fill="url(#${stripeId})"
          stroke="none"
          clip-path="url(#${armClipId})"
        />
        <path d="${CLAPPER_ARM_PATH}" />
      </g>
      <circle cx="4" cy="11" r="1.1" fill="currentColor" stroke="none" />
    </svg>`;
  return wrap;
}

function shieldToggleLabel(show, active) {
  return active
    ? `Shield active for ${show} — click to pause`
    : `Shield paused for ${show} — click to enable`;
}

function updateShieldCount(shows) {
  if (!metricsTextEl) return;
  const activeCount = shows.filter((s) => isShowActive(s)).length;
  metricsTextEl.textContent = `${activeCount}/${shows.length} Shields Active`;
}

function rowForShow(show) {
  return Array.from(listEl.children).find((el) => el.dataset?.show === show) || null;
}

function playClapSettle(ui) {
  if (!ui) return;
  ui.classList.remove("is-clapping");
  void ui.getBoundingClientRect();
  ui.classList.add("is-clapping");
  ui.addEventListener("animationend", () => ui.classList.remove("is-clapping"), { once: true });
}

/**
 * Update one row in place. A full renderShows() replaces the clapper element
 * mid-transition, which cancels the swing animation before it can play.
 */
function applyShieldState(show, active, { animate = false } = {}) {
  const row = rowForShow(show);
  const input = row?.querySelector(".pa-clapper-input");
  if (!input) return false;

  row.classList.toggle("show-paused", !active && !pendingKeywordSync.has(show));
  if (input.checked !== active) input.checked = active;
  input.setAttribute("aria-label", shieldToggleLabel(show, active));
  if (animate && !active) playClapSettle(row.querySelector(".pa-clapper-ui"));
  return true;
}

function removeIconSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("d", "M18 6 6 18");
  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("d", "m6 6 12 12");
  svg.append(p1, p2);
  return svg;
}

function renderShows(shows) {
  listEl.innerHTML = "";
  updateShieldCount(shows);

  const isEmpty = !shows.length;
  emptyEl.classList.toggle("hidden", !isEmpty);
  if (pauseAllBtn) pauseAllBtn.disabled = isEmpty;
  if (enableAllBtn) enableAllBtn.disabled = isEmpty;

  shows.forEach((show) => {
    const li = document.createElement("li");
    li.className = "media-row";
    li.dataset.show = show;
    if (!isShowActive(show) && !pendingKeywordSync.has(show)) li.classList.add("show-paused");

    const posterWrap = document.createElement("div");
    posterWrap.className = "poster-wrap";

    const posterImg = document.createElement("img");
    posterImg.className = "poster";
    fillPosterImg(posterImg, posterUrlFromPath(showThumbnails[show]), show);
    posterWrap.appendChild(posterImg);

    const meta = document.createElement("div");
    meta.className = "meta-content";

    const titleEl = document.createElement("h3");
    titleEl.className = "title";
    titleEl.textContent = show;

    const statusLine = document.createElement("span");
    statusLine.className = "show-sync-status";
    statusLine.setAttribute("aria-live", "polite");

    const refEl = document.createElement("span");
    refEl.className = "ref-code";
    refEl.textContent = refIdForShow(show);

    meta.append(titleEl, statusLine, refEl);

    const actions = document.createElement("div");
    actions.className = "actions";

    const toggleBtn = document.createElement("label");
    toggleBtn.className = "toggle-btn pa-clapper";
    const swInput = document.createElement("input");
    swInput.type = "checkbox";
    swInput.className = "pa-clapper-input";
    swInput.dataset.show = show;
    swInput.checked = isShowActive(show);
    swInput.setAttribute("aria-label", shieldToggleLabel(show, isShowActive(show)));
    toggleBtn.append(swInput, clapperboardToggleUi());

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "delete-btn";
    removeBtn.dataset.show = show;
    removeBtn.setAttribute("aria-label", `Remove ${show}`);
    removeBtn.appendChild(removeIconSvg());

    if (pendingKeywordSync.has(show)) {
      li.classList.add("is-loading");
      li.setAttribute("aria-busy", "true");
      swInput.disabled = true;
      removeBtn.disabled = true;
      statusLine.textContent = "Reading the script…";
      const overlay = document.createElement("div");
      overlay.className = "poster-loading-overlay";
      overlay.setAttribute("aria-hidden", "true");
      const spin = document.createElement("div");
      spin.className = "poster-loading-spinner";
      overlay.appendChild(spin);
      posterWrap.appendChild(overlay);
    } else if (failedKeywordSync.has(show)) {
      li.classList.add("is-error");
      statusLine.textContent = "Couldn't read the script — try re-adding it.";
    }

    actions.append(toggleBtn, removeBtn);
    li.append(posterWrap, meta, actions);
    listEl.appendChild(li);
  });
}

const PROTECTION_ISSUE_TEXT = {
  "no-key": "No OpenAI key set, so only the most obvious spoilers are blurred.",
  "bad-key": "OpenAI rejected your key, so only the most obvious spoilers are blurred.",
  "no-credit": "Your OpenAI account is out of credit, so only the most obvious spoilers are blurred.",
  unreachable: "Can't reach OpenAI right now, so some spoilers may get through. Posts are rechecked automatically.",
};
const TITLE_SEARCH_ISSUE_TEXT = "Title search isn't working. Check your connection and TMDB token.";
let protectionIssue = "";
let titleSearchFailed = false;

function renderWarning() {
  const text = [PROTECTION_ISSUE_TEXT[protectionIssue], titleSearchFailed && TITLE_SEARCH_ISSUE_TEXT]
    .filter(Boolean)
    .join(" ");
  warningTextEl.textContent = text;
  warningEl.hidden = !text;
}

openSettingsBtn.addEventListener("click", () => chrome.runtime.openOptionsPage());

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.protectionIssue) return;
  protectionIssue = changes.protectionIssue.newValue || "";
  renderWarning();
});

chrome.storage.local.get(["protectionIssue"], (result) => {
  protectionIssue = result.protectionIssue || "";
  renderWarning();
});

function requestKeywordRefresh(show, isRefresh = false, tmdbSelection = null) {
  debugLog("[Plot Armor popup] Sending show to background", { show, isRefresh, tmdbSelection });
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      { type: "SHOW_ADDED", showName: show, tmdbSelection: tmdbSelection || undefined },
      (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!response?.ok) {
          reject(new Error(response?.error || "Unknown error"));
          return;
        }
        debugLog("[Plot Armor popup] Background processing succeeded", response.data);
        resolve(response.data);
      }
    );
  });
}

function requestShowRemoval(show) {
  debugLog("[Plot Armor popup] Removing show", { show });
  chrome.runtime.sendMessage({ type: "SHOW_REMOVED", showName: show }, (response) => {
    if (chrome.runtime.lastError) {
      console.error("Plot Armor background remove message error:", chrome.runtime.lastError.message);
      return;
    }
    if (!response?.ok) {
      console.error("Plot Armor failed to remove show keywords:", response?.error || "Unknown error");
      return;
    }
    debugLog("[Plot Armor popup] Show removal processed", response.data);
  });
}

async function addShow() {
  if (!hasValidTmdbSelection(selectedSuggestion)) return;

  const show = selectedSuggestion.title.trim();
  const tmdbSel = selectedSuggestion;

  inputEl.value = "";
  selectedSuggestion = null;
  syncAddButtonState();
  hideSuggestions();

  const shows = await loadSyncState();
  const exists = shows.some((item) => item.toLowerCase() === show.toLowerCase());

  if (!exists) {
    const updatedShows = [...shows, show];
    activeShowMap[show] = true;
    if (tmdbSel?.posterPath) {
      showThumbnails[show] = tmdbSel.posterPath;
      await saveThumbnails();
    }
    await saveSyncState(updatedShows);
  }

  const currentShows = await loadSyncState();
  pendingKeywordSync.add(show);
  failedKeywordSync.delete(show);
  renderShows(currentShows);

  let syncFailed = false;
  try {
    const result = await requestKeywordRefresh(show, exists, tmdbSel);
    syncFailed = Boolean(result?.incomplete);
  } catch (err) {
    syncFailed = true;
    console.error("[Plot Armor popup] Story graph failed", err);
  } finally {
    pendingKeywordSync.delete(show);
    if (syncFailed) failedKeywordSync.add(show);
    renderShows(await loadSyncState());
  }
}

addBtn.addEventListener("click", addShow);
inputEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") addShow();
});

inputEl.addEventListener("input", () => {
  selectedSuggestion = null;
  syncAddButtonState();
  const query = inputEl.value.trim();
  if (query.length < 2) {
    clearTimeout(searchDebounce);
    latestSearchToken += 1;
    hideSuggestions();
    return;
  }
  searchTmdbSuggestions(query);
});

listEl.addEventListener("change", async (event) => {
  const input = event.target.closest(".pa-clapper-input");
  if (!input) return;
  const showToToggle = input.dataset.show;
  if (!showToToggle) return;
  const active = input.checked;
  const shows = await loadSyncState();
  activeShowMap[showToToggle] = active;
  await saveSyncState(shows);
  applyShieldState(showToToggle, active, { animate: true });
  updateShieldCount(shows);
});

listEl.addEventListener("click", async (event) => {
  const removeBtn = event.target.closest(".delete-btn");
  if (!removeBtn) return;

  const showToRemove = removeBtn.dataset.show;
  if (!showToRemove) return;

  const shows = await loadSyncState();
  const updatedShows = shows.filter((showName) => showName !== showToRemove);
  delete activeShowMap[showToRemove];

  if (showThumbnails[showToRemove]) {
    delete showThumbnails[showToRemove];
    await saveThumbnails();
  }

  await saveSyncState(updatedShows);
  renderShows(updatedShows);
  requestShowRemoval(showToRemove);
});

function hideSuggestions() {
  suggestionsEl.classList.add("hidden");
  suggestionsEl.innerHTML = "";
}

function selectSuggestion(suggestion) {
  selectedSuggestion = suggestion;
  inputEl.value = suggestion.title;
  hideSuggestions();
  syncAddButtonState();
}

function suggestionThumbFallback() {
  const fallback = document.createElement("div");
  fallback.className = "suggestion-thumb-fallback";
  fallback.textContent = "—";
  return fallback;
}

function renderSuggestions(results) {
  suggestionsEl.innerHTML = "";
  if (!results.length) {
    hideSuggestions();
    return;
  }

  results.forEach((result) => {
    const item = document.createElement("li");
    item.className = "suggestion-item";
    item.dataset.id = String(result.id);
    item.dataset.title = result.title;
    item.dataset.year = result.year || "";
    item.dataset.mediaType = result.mediaType;
    item.dataset.posterPath = result.posterPath || "";

    const thumbWrap = document.createElement("div");
    thumbWrap.className = "suggestion-thumb-wrap";
    const url = posterUrlFromPath(result.posterPath);
    if (!url) {
      thumbWrap.appendChild(suggestionThumbFallback());
    } else {
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("error", () => {
        thumbWrap.replaceChildren(suggestionThumbFallback());
      });
      thumbWrap.appendChild(img);
    }

    const title = document.createElement("div");
    title.className = "suggestion-title";
    title.textContent = result.title;

    const meta = document.createElement("div");
    meta.className = "suggestion-meta";
    const mediaLabel = result.mediaType === "tv" ? "TV" : "MOV";
    meta.textContent = `${mediaLabel}${result.year ? ` · ${result.year}` : ""}`;

    const textWrap = document.createElement("div");
    textWrap.className = "suggestion-text";
    textWrap.append(title, meta);

    item.append(thumbWrap, textWrap);
    suggestionsEl.appendChild(item);
  });

  suggestionsEl.classList.remove("hidden");
}

function searchTmdbSuggestions(query) {
  if (searchDebounce) clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => {
    const token = ++latestSearchToken;
    chrome.runtime.sendMessage({ type: "TMDB_SEARCH", query }, (response) => {
      const failed = Boolean(chrome.runtime.lastError) || !response?.ok;
      if (token !== latestSearchToken) return;
      titleSearchFailed = failed;
      renderWarning();
      if (failed) {
        hideSuggestions();
        return;
      }
      renderSuggestions(response.data?.results || []);
    });
  }, 220);
}

suggestionsEl.addEventListener("click", (event) => {
  const item = event.target.closest(".suggestion-item");
  if (!item) return;
  selectSuggestion({
    id: Number(item.dataset.id),
    title: item.dataset.title,
    year: item.dataset.year || "",
    mediaType: item.dataset.mediaType,
    posterPath: item.dataset.posterPath || "",
  });
});

document.addEventListener("click", (event) => {
  if (!event.target.closest(".input-wrap-v0")) hideSuggestions();
});

async function setAllShields(active) {
  const shows = await loadSyncState();
  shows.forEach((show) => {
    activeShowMap[show] = active;
  });
  await saveSyncState(shows);
  const allApplied = shows.every((show) => applyShieldState(show, active, { animate: true }));
  if (allApplied) updateShieldCount(shows);
  else renderShows(shows);
}

pauseAllBtn?.addEventListener("click", () => setAllShields(false));
enableAllBtn?.addEventListener("click", () => setAllShields(true));

Promise.all([loadSyncState(), loadThumbnails()]).then(([shows]) => {
  renderShows(shows);
  syncAddButtonState();
});
