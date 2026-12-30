// Options page script for Plot Armor

/** The two report lists: spoilers that got through, and posts that were hidden by mistake. */
const REPORT_LISTS = {
  missed_spoilers: {
    tab: "Got through",
    emptyTitle: "No missed spoilers yet",
    emptyHint: "If a spoiler gets through, point at the post and click its shield.",
  },
  false_positives: {
    tab: "Hidden by mistake",
    emptyTitle: "Nothing hidden by mistake yet",
    emptyHint: "If a post shouldn't have been hidden, show it, then click “Not a spoiler?”.",
  },
};
const REPORT_KEYS = Object.keys(REPORT_LISTS);

const byId = (id) => document.getElementById(id);
const openaiKeyInput = byId("openaiKey");
const tmdbTokenInput = byId("tmdbToken");
const tabButtons = { missed_spoilers: byId("missedTab"), false_positives: byId("wrongTab") };

let reports = Object.fromEntries(REPORT_KEYS.map((key) => [key, []]));
let shownList = REPORT_KEYS[0];

const statusTimers = new WeakMap();
function showStatus(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
  clearTimeout(statusTimers.get(element));
  statusTimers.set(
    element,
    setTimeout(() => {
      element.textContent = "";
    }, 4000)
  );
}

/** Focus goes to the safe answer when a question opens, then to `next`, so the keyboard never loses its place. */
function openQuestion(boxId, keepButtonId) {
  byId(boxId).hidden = false;
  byId(keepButtonId).focus();
}
function closeQuestion(boxId, next) {
  byId(boxId).hidden = true;
  next.focus();
}

// --- Keys ---

async function loadSavedKeys() {
  try {
    const saved = await chrome.storage.local.get(["OPENAI_API_KEY", "TMDB_READ_ACCESS_TOKEN"]);
    openaiKeyInput.value = saved.OPENAI_API_KEY || "";
    tmdbTokenInput.value = saved.TMDB_READ_ACCESS_TOKEN || "";
  } catch (error) {
    console.error("Error loading saved keys:", error);
  }
}

byId("optionsForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = byId("status");
  const values = {};
  if (openaiKeyInput.value.trim()) values.OPENAI_API_KEY = openaiKeyInput.value.trim();
  if (tmdbTokenInput.value.trim()) values.TMDB_READ_ACCESS_TOKEN = tmdbTokenInput.value.trim();
  if (!Object.keys(values).length) {
    showStatus(status, "Enter at least one key.", true);
    return;
  }

  try {
    await chrome.storage.local.set(values);
    showStatus(status, "Saved");
  } catch (error) {
    console.error("Error saving keys:", error);
    showStatus(status, "Couldn't save. Please try again.", true);
  }
});

byId("clearBtn").addEventListener("click", async () => {
  if (!confirm("Remove both saved keys?")) return;
  const status = byId("status");
  try {
    await chrome.storage.local.remove(["OPENAI_API_KEY", "TMDB_READ_ACCESS_TOKEN"]);
    openaiKeyInput.value = "";
    tmdbTokenInput.value = "";
    showStatus(status, "Keys removed");
  } catch (error) {
    console.error("Error clearing keys:", error);
    showStatus(status, "Couldn't remove the keys. Please try again.", true);
  }
});

// --- Where it works ---

const siteSwitches = Object.fromEntries(["reddit", "x", "youtube", "other"].map((id) => [id, byId(`site-${id}`)]));
/** "Other" also needs Chrome's permission. */
const OTHER_SITES = { origins: ["https://*/*"] };

async function showSites() {
  const { disabledSites = [] } = await chrome.storage.sync.get(["disabledSites"]);
  Object.entries(siteSwitches).forEach(([id, input]) => (input.checked = !disabledSites.includes(id)));
  siteSwitches.other.checked &&= await chrome.permissions.contains(OTHER_SITES);
}

let lastSiteChange = Promise.resolve();
/** One at a time, so quick clicks cannot undo each other. */
function changeSites(change) {
  lastSiteChange = lastSiteChange.then(async () => {
    try {
      await change();
    } catch (error) {
      console.error("Error changing sites:", error);
      showStatus(byId("sitesStatus"), "Couldn't change that. Please try again.", true);
    }
    // Also when the user says no to Chrome.
    await showSites();
  }).catch((error) => console.error("Error showing sites:", error));
}
const refreshSites = () => changeSites(() => {});

Object.entries(siteSwitches).forEach(([siteId, input]) => {
  input.addEventListener("change", () => {
    const isOn = input.checked;
    // Asked right away: Chrome only allows it straight after a click. It asks the user the first time.
    const isAllowed = siteId !== "other" || !isOn || chrome.permissions.request(OTHER_SITES);
    changeSites(async () => {
      if (!(await isAllowed)) return;
      const { disabledSites = [] } = await chrome.storage.sync.get(["disabledSites"]);
      const others = disabledSites.filter((id) => id !== siteId);
      await chrome.storage.sync.set({ disabledSites: isOn ? others : [...others, siteId] });
    });
  });
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync" && changes.disabledSites) refreshSites();
});
chrome.permissions.onAdded.addListener(refreshSites);
chrome.permissions.onRemoved.addListener(refreshSites);

// --- Reports ---

function formatReportTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function parseWebUrl(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function textButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "text-btn";
  button.textContent = label;
  button.addEventListener("click", () => onClick(button));
  return button;
}

/** Through background.js, which may be adding to or sending from the same list. */
async function deleteReports(list) {
  const ids = list.map((report) => report.id);
  const response = await chrome.runtime.sendMessage({ type: "DELETE_REPORTS", list: shownList, ids }).catch(() => null);
  if (!response?.ok) showStatus(byId("reportsStatus"), "Couldn't delete. Please try again.", true);
}

function buildReportItem(report) {
  const item = document.createElement("li");
  item.className = "report";

  const text = document.createElement("p");
  text.textContent = report.text || "(no text)";

  const details = document.createElement("div");
  details.className = "row report-details";
  // A missed spoiler has no matched title, so list the ones that were on.
  const title = report.show || (report.activeShows || []).join(", ");
  if (title) {
    const strong = document.createElement("strong");
    strong.textContent = title;
    details.append(strong);
  }
  const url = parseWebUrl(report.url);
  if (url) {
    const link = document.createElement("a");
    link.href = url.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = url.hostname.replace(/^www\./, "");
    link.title = report.url;
    details.append(link);
  }
  const time = document.createElement("span");
  time.textContent = formatReportTime(report.timestamp);
  const actions = document.createElement("div");
  actions.className = "row actions";
  actions.append(
    textButton("Copy", async (button) => {
      const isCopied = await navigator.clipboard.writeText(JSON.stringify(report, null, 2)).then(
        () => true,
        () => false
      );
      button.textContent = isCopied ? "Copied" : "Couldn't copy";
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    }),
    textButton("Delete", () => deleteReports([report]))
  );
  details.append(time, actions);

  item.append(text, details);
  return item;
}

/** `withList: false` leaves the shown list and an open question alone. */
function renderReports({ withList = true } = {}) {
  const focused = document.activeElement;
  REPORT_KEYS.forEach((key) => {
    tabButtons[key].textContent = `${REPORT_LISTS[key].tab} (${reports[key].length})`;
    tabButtons[key].setAttribute("aria-pressed", String(key === shownList));
  });
  const shown = reports[shownList];
  byId("exportReportsBtn").disabled = REPORT_KEYS.every((key) => !reports[key].length);
  byId("clearReportsBtn").disabled = !shown.length;
  if (withList) {
    byId("clearReportsConfirm").hidden = true;
    byId("reportsEmpty").hidden = shown.length > 0;
    byId("reportsEmptyTitle").textContent = REPORT_LISTS[shownList].emptyTitle;
    byId("reportsEmptyHint").textContent = REPORT_LISTS[shownList].emptyHint;
    byId("reportsList").replaceChildren(...[...shown].reverse().map(buildReportItem));
  }
  // The focused button went away or was turned off.
  if (!focused.isConnected || focused.disabled || focused.closest("[hidden]")) {
    tabButtons[shownList].focus({ preventScroll: true });
  }
}

/** Without `sent`, which background.js changes and the page does not show. */
const describeReports = (list) => JSON.stringify(list.map((report) => ({ ...report, sent: undefined })));

function setReports(values) {
  const before = describeReports(reports[shownList]);
  REPORT_KEYS.forEach((key) => {
    if (key in values) reports[key] = Array.isArray(values[key]) ? values[key] : [];
  });
  renderReports({ withList: describeReports(reports[shownList]) !== before });
}

REPORT_KEYS.forEach((key) => {
  tabButtons[key].addEventListener("click", () => {
    shownList = key;
    renderReports();
  });
});

byId("exportReportsBtn").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(reports, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `plot-armor-reports-${new Date().toISOString().slice(0, 10)}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

byId("clearReportsBtn").addEventListener("click", () => {
  const count = reports[shownList].length;
  byId("clearReportsText").textContent = `Delete ${count} report${count === 1 ? "" : "s"} for good?`;
  openQuestion("clearReportsConfirm", "clearReportsCancelBtn");
});
byId("clearReportsCancelBtn").addEventListener("click", () => {
  closeQuestion("clearReportsConfirm", byId("clearReportsBtn"));
});
byId("clearReportsOkBtn").addEventListener("click", () => {
  // The delete button is off once the list is empty.
  closeQuestion("clearReportsConfirm", tabButtons[shownList]);
  deleteReports(reports[shownList]);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  const changed = REPORT_KEYS.filter((key) => changes[key]);
  if (changed.length) setReports(Object.fromEntries(changed.map((key) => [key, changes[key].newValue])));
});

// --- Activity ---

function formatMetricsSummary(m) {
  const lines = [
    `Posts checked:     ${m.totalChecks ?? 0}`,
    `Decided by rules:  ${m.localInterceptPct ?? 0}%`,
    `Remembered:        ${m.cacheHitPct ?? 0}%`,
    `Checked by AI:     ${m.llmChecks ?? 0} (${m.llmCheckPct ?? 0}%)`,
    `AI requests:       ${m.llmCalls ?? 0}`,
    `Detector version:  ${m.detectorVersion || "—"}`,
  ];
  const buckets = Object.entries(m.bySource || {}).sort((a, b) => b[1] - a[1]);
  if (buckets.length) lines.push("", "By source:", ...buckets.map(([key, count]) => `  ${key}: ${count}`));
  return lines.join("\n");
}

function renderMetrics(m) {
  const stats = [
    ["Posts checked", m.totalChecks ?? 0],
    ["Needed AI", `${m.llmCheckPct ?? 0}%`],
    ["AI requests", m.llmCalls ?? 0],
  ];
  byId("metricsStats").replaceChildren(
    ...stats.map(([label, value]) => {
      const box = document.createElement("div");
      const number = document.createElement("dd");
      number.textContent = typeof value === "number" ? value.toLocaleString() : value;
      const name = document.createElement("dt");
      name.textContent = label;
      box.append(name, number);
      return box;
    })
  );
  const since = formatReportTime(m.startedAt);
  byId("metricsSince").textContent = `${since ? `Since ${since}. ` : ""}Starts over when detection is updated.`;
  byId("metricsSummary").textContent = formatMetricsSummary(m);
}

/** The extension answers {ok: false} on failure, which must not be shown as zeros. */
async function requestMetrics(type) {
  const response = await chrome.runtime.sendMessage({ type });
  if (!response?.ok || !response.data) throw new Error(response?.error || "No reply from the extension");
  return response.data;
}

async function loadMetrics() {
  try {
    renderMetrics(await requestMetrics("GET_METRICS"));
  } catch (error) {
    console.error("Error loading metrics:", error);
    showStatus(byId("metricsStatus"), "Couldn't load the counts. Reload this page to try again.", true);
  }
}

byId("copyMetricsBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(byId("metricsSummary").textContent);
    showStatus(byId("metricsStatus"), "Copied");
  } catch (_) {
    showStatus(byId("metricsStatus"), "Couldn't copy.", true);
  }
});

byId("resetMetricsBtn").addEventListener("click", () => {
  openQuestion("resetMetricsConfirm", "resetMetricsCancelBtn");
});
byId("resetMetricsCancelBtn").addEventListener("click", () => {
  closeQuestion("resetMetricsConfirm", byId("resetMetricsBtn"));
});
byId("resetMetricsOkBtn").addEventListener("click", async () => {
  closeQuestion("resetMetricsConfirm", byId("resetMetricsBtn"));
  try {
    renderMetrics(await requestMetrics("RESET_METRICS"));
    showStatus(byId("metricsStatus"), "Counts reset");
  } catch (error) {
    console.error("Error resetting metrics:", error);
    showStatus(byId("metricsStatus"), "Couldn't reset the counts.", true);
  }
});

renderReports();
loadSavedKeys();
refreshSites();
chrome.storage.local.get(REPORT_KEYS).then(setReports);
loadMetrics();
