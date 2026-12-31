const STORAGE_KEY = "protectedShows";
const ACTIVE_SHOWS_KEY = "activeProtectedShows";
const SHOW_THUMBNAILS_KEY = "showThumbnails";
/** Which TMDB title each show is, so a retry or another computer does not pick a namesake. */
const SHOW_TMDB_IDS_KEY = "showTmdbIds";
const STORY_RETRIES_KEY = "storyRetries";
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w92";
/** Chrome outlines an image that has no picture, so titles without a poster get a clear one. */
const NO_POSTER = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const DEBUG = false;

const inputEl = document.getElementById("showInput");
const listEl = document.getElementById("showList");
const emptyEl = document.getElementById("emptyState");
const metricsTextEl = document.getElementById("metricsText");
const suggestionsEl = document.getElementById("suggestions");
const listHeadEl = document.getElementById("listHead");
const enableAllBtn = document.getElementById("enableAllBtn");
const pauseAllBtn = document.getElementById("pauseAllBtn");
const warningEl = document.getElementById("protectionWarning");
const warningTextEl = document.getElementById("protectionWarningText");

let searchDebounce = null;
let latestSearchToken = 0;
let suggestions = [];
let highlightedIndex = -1;
let showThumbnails = {};
let activeShowMap = {};
let showTmdbIds = {};
/** Shows whose story graph is missing: the background worker retries those with a `nextAt` */
let storyRetries = {};
/** Shows currently waiting on background keyword / graph sync */
const pendingKeywordSync = new Set();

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

function fillPosterImg(img, url, showName = "") {
  img.alt = url && showName ? `${showName} poster` : "";
  img.src = url || NO_POSTER;
  img.loading = "lazy";
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  img.onerror = () => {
    img.onerror = null;
    img.src = NO_POSTER;
    img.alt = "";
  };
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
        [SHOW_TMDB_IDS_KEY]: showTmdbIds,
      },
      resolve
    );
  });
}

function loadSyncState() {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.get([STORAGE_KEY, ACTIVE_SHOWS_KEY, SHOW_TMDB_IDS_KEY], (result) => {
      if (chrome.runtime.lastError || !result) {
        reject(new Error(chrome.runtime.lastError?.message || "Could not read the saved titles"));
        return;
      }
      const shows = result[STORAGE_KEY] || [];
      activeShowMap = result[ACTIVE_SHOWS_KEY] || {};
      showTmdbIds = result[SHOW_TMDB_IDS_KEY] || {};
      resolve(shows);
    });
  });
}

let lastListTask = Promise.resolve();

/** Runs changes to the list one at a time, so two quick clicks cannot undo each other. */
function inOrder(task) {
  const result = lastListTask.then(task);
  lastListTask = result.catch(() => {});
  return result;
}

const readShows = () => inOrder(loadSyncState);

/** `change` gets the saved titles, and returns the new list if it differs. */
function changeShows(change) {
  return inOrder(async () => {
    const shows = await loadSyncState();
    const updatedShows = change(shows) || shows;
    await saveSyncState(updatedShows);
    return updatedShows;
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

function shieldToggleLabel(show, active) {
  return active ? `Hiding ${show} spoilers. Click to pause` : `${show} is paused. Click to turn on`;
}

function gaveUpOnStory(show) {
  return isShowActive(show) && Boolean(storyRetries[show]) && !storyRetries[show].nextAt;
}

/** `text` fits on one line together with the reference code, `hint` explains it when pointed at. */
function showStatus(show) {
  if (pendingKeywordSync.has(show)) return { text: "Getting story…" };
  if (!isShowActive(show)) return { text: "Paused" };
  const retry = storyRetries[show];
  if (!retry) return { text: "On" };
  if (!retry.nextAt) return { text: "Failed, re-add it", hint: "Couldn't get this title's story. Add it again to retry." };
  if (retry.isEmpty)
    return { text: "No story yet", hint: "This title may not be out yet. Plot Armor checks again every week." };
  return { text: "Not ready yet", hint: "Plot Armor will try again soon." };
}

function fillStatus(element, show) {
  const { text, hint = "" } = showStatus(show);
  element.textContent = text;
  element.title = hint;
  element.dataset.ref = refIdForShow(show);
}

function updateListHead(shows) {
  const activeCount = shows.filter((s) => isShowActive(s)).length;
  listHeadEl.hidden = !shows.length;
  metricsTextEl.textContent = `${activeCount} of ${shows.length} shields on`;
  enableAllBtn.disabled = activeCount === shows.length;
  pauseAllBtn.disabled = activeCount === 0;
}

function rowForShow(show) {
  return Array.from(listEl.children).find((el) => el.dataset?.show === show) || null;
}

/** Updates one row in place. A full renderShows() would replace the switch while it is still sliding. */
function applyShieldState(show, active) {
  const row = rowForShow(show);
  const input = row?.querySelector(".switch");
  if (!input) return false;

  row.classList.toggle("show-paused", !active && !pendingKeywordSync.has(show));
  row.classList.toggle("is-error", !pendingKeywordSync.has(show) && gaveUpOnStory(show));
  fillStatus(row.querySelector(".status"), show);
  if (input.checked !== active) input.checked = active;
  input.setAttribute("aria-label", shieldToggleLabel(show, active));
  input.title = shieldToggleLabel(show, active);
  return true;
}

function removeIconSvg() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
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
  updateListHead(shows);
  emptyEl.hidden = shows.length > 0;

  shows.forEach((show) => {
    const li = document.createElement("li");
    li.className = "media-row";
    li.dataset.show = show;
    if (!isShowActive(show) && !pendingKeywordSync.has(show)) li.classList.add("show-paused");

    const posterImg = document.createElement("img");
    posterImg.className = "poster";
    const posterUrl = posterUrlFromPath(showThumbnails[show]);
    fillPosterImg(posterImg, posterUrl, show);
    if (posterUrl) li.style.setProperty("--poster", `url("${CSS.escape(posterUrl)}")`);

    const meta = document.createElement("div");
    meta.className = "meta-content";

    const titleEl = document.createElement("h3");
    titleEl.className = "title";
    titleEl.textContent = show;

    const statusLine = document.createElement("span");
    statusLine.className = "status";
    statusLine.setAttribute("aria-live", "polite");
    fillStatus(statusLine, show);

    meta.append(titleEl, statusLine);

    const swInput = document.createElement("input");
    swInput.type = "checkbox";
    swInput.setAttribute("role", "switch");
    swInput.className = "switch";
    swInput.dataset.show = show;
    swInput.checked = isShowActive(show);
    swInput.title = shieldToggleLabel(show, isShowActive(show));
    swInput.setAttribute("aria-label", swInput.title);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "icon-btn delete-btn";
    removeBtn.title = `Remove ${show}`;
    removeBtn.dataset.show = show;
    removeBtn.setAttribute("aria-label", `Remove ${show}`);
    removeBtn.appendChild(removeIconSvg());

    if (pendingKeywordSync.has(show)) {
      li.classList.add("is-loading");
      li.setAttribute("aria-busy", "true");
      swInput.disabled = true;
      removeBtn.disabled = true;
    } else if (gaveUpOnStory(show)) {
      li.classList.add("is-error");
    }

    li.append(posterImg, meta, swInput, removeBtn);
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
const UNREADABLE_PAGE_TEXT =
  "Plot Armor can't find the posts on this page, so nothing here gets hidden. The site may have changed its layout.";
let protectionIssue = "";
let isPageUnreadable = false;
let titleSearchFailed = false;

function renderWarning() {
  const settingsIssue = [PROTECTION_ISSUE_TEXT[protectionIssue], titleSearchFailed && TITLE_SEARCH_ISSUE_TEXT]
    .filter(Boolean)
    .join(" ");
  warningTextEl.textContent = [isPageUnreadable && UNREADABLE_PAGE_TEXT, settingsIssue].filter(Boolean).join(" ");
  warningEl.hidden = !warningTextEl.textContent;
  // Nothing in settings helps against a changed layout.
  document.getElementById("warningSettingsBtn").hidden = !settingsIssue;
}

["openSettingsBtn", "warningSettingsBtn"].forEach((id) => {
  document.getElementById(id).addEventListener("click", () => chrome.runtime.openOptionsPage());
});

/** Says so when Plot Armor is off on the page the popup was opened over. */
async function showSiteNote() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url && new URL(tab.url);
  if (!url || !/^https?:$/.test(url.protocol)) return;
  const host = url.hostname.replace(/^www\./, "");
  const siteId = [
    ["reddit", /(^|\.)reddit\.com$/],
    ["x", /(^|\.)(x|twitter)\.com$/],
    ["youtube", /^youtube\.com$/],
  ].find(([, pattern]) => pattern.test(host))?.[0] || "other";
  const { disabledSites = [] } = await chrome.storage.sync.get(["disabledSites"]);
  const isOther = siteId === "other";
  // Other sites are only read over https, so on http there is nothing to turn on.
  const isHttp = url.protocol === "http:";
  const isOn =
    !disabledSites.includes(siteId) &&
    (!isOther || (!isHttp && (await chrome.permissions.contains({ origins: ["https://*/*"] }))));
  const button = document.getElementById("siteNoteBtn");
  button.textContent = isOther ? "Change" : "Turn on";
  button.hidden = isOther && isHttp;
  button.onclick = async () => {
    if (isOther) return chrome.runtime.openOptionsPage();
    try {
      // Read again: another switch may have changed since the popup opened.
      const { disabledSites = [] } = await chrome.storage.sync.get(["disabledSites"]);
      await chrome.storage.sync.set({ disabledSites: disabledSites.filter((id) => id !== siteId) });
      document.getElementById("siteNote").hidden = true;
    } catch (error) {
      console.error("Could not turn this site on", error);
      button.textContent = "Try again";
    }
  };
  document.getElementById("siteNote").hidden = isOn;
}
showSiteNote().catch((error) => console.error("Could not check this site", error));

async function showPageStatus() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  // Fails on pages Plot Armor does not run on.
  const status = tab && (await chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_STATUS" }).catch(() => null));
  isPageUnreadable = Boolean(status?.isUnreadable);
  renderWarning();
}
showPageStatus().catch((error) => console.error("Could not ask this page", error));

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local" || !changes.protectionIssue) return;
  protectionIssue = changes.protectionIssue.newValue || "";
  renderWarning();
});

chrome.storage.local.get(["protectionIssue"], (result) => {
  protectionIssue = result.protectionIssue || "";
  renderWarning();
});

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local" || !changes[STORY_RETRIES_KEY]) return;
  storyRetries = changes[STORY_RETRIES_KEY].newValue || {};
  renderShows(await readShows());
});

chrome.storage.local.get([STORY_RETRIES_KEY], async (result) => {
  storyRetries = result[STORY_RETRIES_KEY] || {};
  if (Object.keys(storyRetries).length) renderShows(await readShows());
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

async function addShow(tmdbSel) {
  const show = String(tmdbSel?.title || "").trim();
  if (!show || tmdbSel.id == null || !tmdbSel.mediaType) return;

  inputEl.value = "";
  cancelSearch();

  let exists = false;
  await changeShows((shows) => {
    exists = shows.some((item) => item.toLowerCase() === show.toLowerCase());
    showTmdbIds[show] = { id: tmdbSel.id, mediaType: tmdbSel.mediaType };
    if (exists) return shows;
    activeShowMap[show] = true;
    return [...shows, show];
  });
  if (!exists && tmdbSel.posterPath) {
    showThumbnails[show] = tmdbSel.posterPath;
    await saveThumbnails();
  }

  pendingKeywordSync.add(show);
  renderShows(await readShows());

  try {
    await requestKeywordRefresh(show, exists, tmdbSel);
  } catch (err) {
    console.error("[Plot Armor popup] Story graph failed", err);
  } finally {
    pendingKeywordSync.delete(show);
    renderShows(await readShows());
  }
}

inputEl.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && inputEl.value) {
    event.preventDefault(); // Clears the search instead of closing the popup.
    inputEl.value = "";
    cancelSearch();
  } else if (event.key === "Enter") {
    addShow(suggestions[highlightedIndex]);
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!suggestions.length) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    highlightSuggestion((highlightedIndex + step + suggestions.length) % suggestions.length);
  }
});

inputEl.addEventListener("input", () => {
  const query = inputEl.value.trim();
  if (query.length < 2) cancelSearch();
  else searchTmdbSuggestions(query);
});

listEl.addEventListener("change", async (event) => {
  const input = event.target.closest(".switch");
  if (!input) return;
  const showToToggle = input.dataset.show;
  if (!showToToggle) return;
  const active = input.checked;
  const shows = await changeShows((saved) => {
    if (saved.includes(showToToggle)) activeShowMap[showToToggle] = active;
  });
  applyShieldState(showToToggle, active);
  updateListHead(shows);
});

listEl.addEventListener("click", async (event) => {
  const removeBtn = event.target.closest(".delete-btn");
  if (!removeBtn) return;

  const showToRemove = removeBtn.dataset.show;
  if (!showToRemove) return;

  await changeShows((shows) => {
    delete activeShowMap[showToRemove];
    delete showTmdbIds[showToRemove];
    return shows.filter((showName) => showName !== showToRemove);
  });
  requestShowRemoval(showToRemove);

  if (showThumbnails[showToRemove]) {
    delete showThumbnails[showToRemove];
    await saveThumbnails();
  }
  renderShows(await readShows());
});

function hideSuggestions() {
  suggestionsEl.hidden = true;
  suggestionsEl.innerHTML = "";
  suggestions = [];
  highlightedIndex = -1;
  inputEl.setAttribute("aria-expanded", "false");
  inputEl.removeAttribute("aria-activedescendant");
}

/** Also drops a search still on its way, so its results cannot pop up later. */
function cancelSearch() {
  clearTimeout(searchDebounce);
  latestSearchToken += 1;
  hideSuggestions();
}

function highlightSuggestion(index) {
  highlightedIndex = index;
  Array.from(suggestionsEl.children).forEach((item, i) => {
    item.setAttribute("aria-selected", String(i === index));
    if (i !== index) return;
    inputEl.setAttribute("aria-activedescendant", item.id);
    item.scrollIntoView?.({ block: "nearest" });
  });
}

function renderSuggestions(results) {
  hideSuggestions();
  suggestionsEl.hidden = false;
  inputEl.setAttribute("aria-expanded", "true");

  if (!results.length) {
    const note = document.createElement("li");
    note.className = "suggestion-note";
    note.setAttribute("role", "status");
    note.textContent = "No titles found";
    suggestionsEl.appendChild(note);
    return;
  }

  results.forEach((result, index) => {
    const item = document.createElement("li");
    item.id = `suggestion-${index}`;
    item.className = "suggestion-item";
    item.setAttribute("role", "option");

    const poster = document.createElement("img");
    poster.className = "poster";
    fillPosterImg(poster, posterUrlFromPath(result.posterPath));

    const title = document.createElement("div");
    title.className = "title";
    title.textContent = result.title;

    const meta = document.createElement("div");
    meta.className = "status";
    meta.textContent = [result.mediaType === "tv" ? "TV show" : "Movie", result.year].filter(Boolean).join(" · ");

    const textWrap = document.createElement("div");
    textWrap.className = "suggestion-text";
    textWrap.append(title, meta);

    item.append(poster, textWrap);
    item.addEventListener("click", () => addShow(result));
    item.addEventListener("pointermove", () => {
      if (highlightedIndex !== index) highlightSuggestion(index);
    });
    suggestionsEl.appendChild(item);
  });
  suggestions = results;
  highlightSuggestion(0);
}

function searchTmdbSuggestions(query) {
  if (searchDebounce) clearTimeout(searchDebounce);
  // Counted now, so a slow answer for the shorter text is not shown while typing goes on.
  const token = ++latestSearchToken;
  searchDebounce = setTimeout(() => {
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

document.addEventListener("click", (event) => {
  if (!event.target.closest(".search")) cancelSearch();
});

async function setAllShields(active) {
  const shows = await changeShows((saved) => {
    saved.forEach((show) => {
      activeShowMap[show] = active;
    });
  });
  const allApplied = shows.every((show) => applyShieldState(show, active));
  if (allApplied) updateListHead(shows);
  else renderShows(shows);
}

enableAllBtn.addEventListener("click", () => setAllShields(true));
pauseAllBtn.addEventListener("click", () => setAllShields(false));

loadThumbnails()
  .then(readShows)
  .then(renderShows);
