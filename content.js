const BLUR_CLASS = "plot-armor-blurred";
const OVERLAY_CLASS = "plot-armor-overlay";
const PROCESSED_ATTR = "data-plot-armor-processed";
const CHECK_FAILED_ATTR = "data-plot-armor-check-failed";
/** Waits between rechecks of posts whose check failed; the last one repeats. */
const RECHECK_DELAYS_MS = [5000, 30000, 120000];
const VISIBLE_ATTR = "data-plot-armor-visible";
const USER_REVEALED_ATTR = "data-plot-armor-user-revealed";
const DEBUG = false;
const MIN_TEXT_LENGTH = 40;
const MAX_ANALYZE_CHARS = 900;
const DEBOUNCE_MS = 100;
const EVAL_CONCURRENCY_LIMIT = 5;
const PREFETCH_MARGIN_PX = 1400;
const EXCLUDE_SELECTOR =
  "nav, .toc, .toclevel-1, .toclevel-2, .toclevel-3, .infobox, .references, .metadata, header, footer, aside";
const REDDIT_COMMENT_SELECTOR =
  "shreddit-comment, [data-testid='comment'], [data-test-id='comment'], article[thingid^='t1_'], div[id^='comment-thing-']";

const YOUTUBE_COMMENT_SELECTOR = "ytd-comment-view-model";
/** Video tiles: home, search, channel pages, the "up next" column, playlists and Shorts. */
const YOUTUBE_CARD_SELECTOR = [
  "yt-lockup-view-model",
  "ytm-shorts-lockup-view-model",
  "ytd-video-renderer",
  "ytd-compact-video-renderer",
  "ytd-grid-video-renderer",
  "ytd-playlist-video-renderer",
  "ytd-playlist-panel-video-renderer",
  "ytd-reel-item-renderer",
].join(", ");
const YOUTUBE_WATCH_TITLE_SELECTOR = "ytd-watch-metadata div#title";
const YOUTUBE_WATCH_DESCRIPTION_SELECTOR = "ytd-watch-metadata #bottom-row > #description";

/** App / tool surfaces — not “scroll other people’s posts”. */
const PLOT_ARMOR_EXCLUDED_HOST_SUFFIXES = [
  "chatgpt.com",
  "chat.openai.com",
  "claude.ai",
  "gemini.google.com",
  "copilot.microsoft.com",
  "perplexity.ai",
  "notion.so",
  "slack.com",
  "discord.com",
  "figma.com",
  "linear.app",
  "trello.com",
  "atlassian.net",
];

const PLOT_ARMOR_EXCLUDED_HOST_PREFIXES = [
  "mail.",
  "docs.",
  "drive.",
  "calendar.",
  "meet.",
  "admin.",
  "app.",
];

const PLOT_ARMOR_EXCLUDED_PATH_RE =
  /^\/(chat|c|compose|inbox|mail|login|signin|signup|account|settings|admin|dashboard)(\/|$)/i;

function collapseWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/** Whole-name match: "netflix.com" and "fedex.com" also end in "x.com". */
function isXHost() {
  return hostMatchesSuffix(location.hostname, "twitter.com") || hostMatchesSuffix(location.hostname, "x.com");
}

function isRedditHost() {
  return hostMatchesSuffix(location.hostname, "reddit.com");
}

function isWikipediaHost() {
  return hostMatchesSuffix(location.hostname, "wikipedia.org");
}

/** The main site only: Studio, Music and the mobile site are built differently. */
function isYouTubeHost() {
  return /^(www\.)?youtube\.com$/i.test(location.hostname);
}

function hostMatchesSuffix(hostname, suffix) {
  const host = String(hostname || "").toLowerCase();
  const base = String(suffix || "").toLowerCase();
  return host === base || host.endsWith(`.${base}`);
}

function isPlotArmorExcludedHost() {
  const host = location.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local")) return true;
  if (PLOT_ARMOR_EXCLUDED_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) return true;
  return PLOT_ARMOR_EXCLUDED_HOST_SUFFIXES.some((suffix) => hostMatchesSuffix(host, suffix));
}

function isPlotArmorExcludedPath() {
  return PLOT_ARMOR_EXCLUDED_PATH_RE.test(location.pathname || "");
}

/** First-class feed targets (custom selectors). */
function isPlotArmorSupportedHost() {
  return isRedditHost() || isXHost() || isWikipediaHost() || isYouTubeHost();
}

/** Chat / compose UIs: big contenteditable or textarea in view — not spoiler feeds. */
function isPrimaryChatOrComposerUi() {
  if (!(document.body instanceof Element)) return false;
  const composerSel = [
    '[contenteditable="true"][role="textbox"]',
    '[contenteditable="true"][data-placeholder]',
    '[contenteditable="plaintext-only"]',
    "textarea[placeholder]",
    '[aria-label*="message" i][contenteditable="true"]',
    "form textarea",
  ].join(", ");
  const viewHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
  for (const el of document.querySelectorAll(composerSel)) {
    if (!(el instanceof Element)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 24) continue;
    if (rect.bottom > 0 && rect.top < viewHeight) return true;
  }
  return false;
}

/** Article / post-shaped read-only pages (news, blogs) — safe generic target. */
function isLikelyReadOnlyContentPage() {
  const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute("content") || "";
  if (/^article$/i.test(ogType)) return true;

  for (const el of document.querySelectorAll("article, [role='article']")) {
    if (collapseWhitespace(el.innerText).length >= MIN_TEXT_LENGTH) return true;
  }
  return false;
}

/**
 * Run only where users read third-party posts/articles — not in app/chat UIs.
 * Known feeds always on; other sites only if article-shaped and no composer detected.
 */
function shouldActivatePlotArmor() {
  if (isPlotArmorExcludedHost()) return false;
  // On YouTube, /c/ is a channel page, not a chat.
  if (isPlotArmorExcludedPath() && !isYouTubeHost()) return false;
  if (isPlotArmorSupportedHost()) return true;
  if (isPrimaryChatOrComposerUi()) return false;
  return isLikelyReadOnlyContentPage();
}

let missingExtensionRuntimeLogged = false;

/** MV3 content scripts normally have chrome.runtime; it can be missing after disable/reload races or in odd frames. */
function getExtensionRuntime() {
  try {
    if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) return chrome.runtime;
    if (typeof browser !== "undefined" && browser?.runtime?.sendMessage) return browser.runtime;
  } catch (_) {
    return null;
  }
  return null;
}

const MESSAGE_CHANNEL_CLOSED_RE =
  /message channel closed before a response was received/i;

async function sendExtensionMessage(message, { retries = 1 } = {}) {
  const rt = getExtensionRuntime();
  if (!rt) {
    if (!missingExtensionRuntimeLogged) {
      missingExtensionRuntimeLogged = true;
      debugLog("Extension messaging unavailable (runtime missing); stopping observers for this tab.");
      shutdownObservers();
    }
    return null;
  }

  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await rt.sendMessage(message);
    } catch (error) {
      lastError = error;
      if (isContextInvalidated(error)) {
        shutdownObservers();
        return null;
      }
      const msg = String(error?.message || error);
      if (MESSAGE_CHANNEL_CLOSED_RE.test(msg) && attempt < retries) {
        debugLog("SEMANTIC_CHECK channel closed; retrying after service worker wake", { attempt });
        await new Promise((resolve) => setTimeout(resolve, 400 + attempt * 300));
        // The site was turned off meanwhile.
        if (observersStopped && message.type === "SEMANTIC_CHECK") return null;
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

let processVisibleDebounce = null;
let observedContainers = new WeakSet();
const visibleContainers = new Set();
const queuedContainers = new WeakSet();
/** Survives Reddit re-hydrating shreddit nodes after a reveal click, and YouTube reusing nodes. */
const userRevealedKeys = new Set();
/** The last answer for each post, kept so a "this was a spoiler" report can say what went wrong. */
const lastVerdicts = new WeakMap();
/** YouTube only: what each node held when it was checked, to notice when YouTube puts something new in it. */
const youtubeCheckedContent = new WeakMap();
const plotArmorRevealNodes = new WeakMap();
const evaluationGeneration = new WeakMap();
const pendingRedditReportSessions = new WeakMap();
const pendingEvaluationQueue = [];
let activeEvaluations = 0;
/** Goes up when the shield list changes, so checks started before that are thrown away. */
let shieldListVersion = 0;
let redditEarlyRevealInstalled = false;

/** X virtualizes timeline cells; we must unobserve removed nodes or IO holds strong refs and scroll/load stalls. */
function cleanupObservedContainer(container) {
  if (!(container instanceof Element)) return;
  if (!observedContainers.has(container)) return;
  const revealed = wasPlotArmorUserRevealed(container);
  const blurSurface = getPlotArmorBlurSurface(container);
  if (blurSurface.classList.contains(BLUR_CLASS) || container.classList.contains(BLUR_CLASS)) {
    revealContainer(container, { skipReport: true });
  }
  intersectionObserver.unobserve(container);
  observedContainers.delete(container);
  visibleContainers.delete(container);
  cancelPendingEvaluation(container);
  container.removeAttribute(VISIBLE_ATTR);
  if (revealed && !isYouTubeHost()) {
    container.setAttribute(PROCESSED_ATTR, "1");
    container.setAttribute(USER_REVEALED_ATTR, "1");
  } else {
    container.removeAttribute(PROCESSED_ATTR);
    container.removeAttribute(USER_REVEALED_ATTR);
  }
}

function cleanupRemovedSubtree(root) {
  if (!(root instanceof Element)) return;
  const sel = getCandidateSelector();
  const toClean = [];
  if (typeof root.matches === "function" && root.matches(sel)) toClean.push(root);
  root.querySelectorAll(sel).forEach((el) => toClean.push(el));
  toClean.forEach((el) => cleanupObservedContainer(el));
}

let candidateSelector = "";
/** The site cannot change while the page is open, and this runs on every page change. */
function getCandidateSelector() {
  candidateSelector = candidateSelector || buildCandidateSelector();
  return candidateSelector;
}

function buildCandidateSelector() {
  if (isRedditHost()) {
    return [
      "shreddit-post",
      "shreddit-comment",
      'article[data-testid="post-container"]',
      '[data-testid="comment"]',
      '[data-test-id="comment"]',
      'div[data-click-id="body"]',
      'article[thingid^="t1_"]',
      'div[id^="comment-thing-"]',
      "article",
    ].join(", ");
  }
  if (isXHost()) {
    // In a feed the whole card, on an opened post its article. Articles further in belong to a quoted post.
    return '[role="article"][data-href], article:not([role="article"] *, article *)';
  }
  if (isYouTubeHost()) {
    return [
      YOUTUBE_COMMENT_SELECTOR,
      YOUTUBE_CARD_SELECTOR,
      YOUTUBE_WATCH_TITLE_SELECTOR,
      YOUTUBE_WATCH_DESCRIPTION_SELECTOR,
    ].join(", ");
  }
  if (isWikipediaHost()) {
    return [
      "[id='mw-content-text'] .mw-parser-output > p",
      "[id='mw-content-text'] .mw-parser-output > ul > li",
      "[id='mw-content-text'] .mw-parser-output td.summary",
      "[id='mw-content-text'] .mw-parser-output td.description",
    ].join(", ");
  }
  // Generic news/blog: article cards only — never `main p` (breaks app UIs).
  return "article, [role='article']";
}

/** The stripes of a VHS label, as in the popup. */
const TAPE_STRIPES = "linear-gradient(90deg, #ffc857 20%, #ff9e3d 0 40%, #ff7a4d 0 60%, #ff5e7e 0 80%, #d94f6c 0)";

/**
 * The report buttons. Shared by the page and Reddit's shadow roots. Labels are drawn with
 * CSS from data-label, so they never become part of the post text that gets checked.
 */
const REPORT_BUTTON_CSS = `
  .plot-armor-report-btn {
    all: initial;
    --pa-fg: #5c6670;
    --pa-strong: #14171a;
    --pa-icon: #c9670f;
    --pa-tape: #1c1714;
    --pa-tape-edge: inset 0 0 0 1px rgba(255, 220, 180, 0.18);
    /* Above the link that covers a whole Reddit post, like Reddit's own buttons. */
    position: relative;
    z-index: 2;
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    box-sizing: border-box;
    height: 24px;
    max-width: 100%;
    margin: 0 4px;
    padding: 0 8px;
    gap: 5px;
    border-radius: 6px;
    color: var(--pa-fg);
    font: 600 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    white-space: nowrap;
    vertical-align: middle;
    cursor: pointer;
    pointer-events: auto;
    user-select: none;
    --pa-open: 0.28s cubic-bezier(0.4, 0, 0.2, 1);
    animation: plot-armor-fade-in 0.15s ease;
    transition: color 0.18s ease, background-color 0.18s ease, box-shadow 0.18s ease, transform 0.12s ease,
      opacity 0.2s ease, padding var(--pa-open), gap var(--pa-open);
  }
  .plot-armor-report-btn[data-pa-theme="dark"] {
    --pa-fg: #9aa0a6;
    --pa-strong: #f1f1f1;
    --pa-icon: #ff9e3d;
  }
  .plot-armor-report-btn svg {
    display: block;
    flex: none;
    width: 15px;
    height: 15px;
    color: var(--pa-icon);
  }
  /* A grid, because its column can slide open to the exact width of the words. */
  .plot-armor-report-btn-text {
    display: inline-grid;
    grid-template-columns: 1fr;
    transition: grid-template-columns var(--pa-open), opacity 0.18s ease;
  }
  .plot-armor-report-btn-text::after {
    content: attr(data-label);
    min-width: 0;
    overflow: hidden;
    line-height: 20px;
  }
  .plot-armor-report-btn.reported {
    color: var(--pa-strong);
  }
  /* Pointed at, it turns into a tape label and the stripes run in along the bottom. */
  .plot-armor-report-btn::before,
  .plot-armor-report-btn--tip .plot-armor-report-btn-text::before {
    content: "";
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: ${TAPE_STRIPES} left bottom / 0 3px no-repeat;
    pointer-events: none;
    transition: background-size var(--pa-open);
  }
  .plot-armor-report-btn:is(:hover, .is-pointed, :focus-visible, .reporting) {
    --pa-icon: #ffc857;
    color: #f3e7d6;
    background-color: var(--pa-tape);
    box-shadow: var(--pa-tape-edge);
  }
  .plot-armor-report-btn:is(:hover, .is-pointed, :focus-visible, .reporting):not(.plot-armor-report-btn--tip)::before,
  .plot-armor-report-btn--tip:is(:hover, .is-pointed, :focus-visible, .reporting, .reported) .plot-armor-report-btn-text::before {
    background-size: 100% 3px;
  }
  .plot-armor-report-btn:active,
  .plot-armor-report-btn.reporting {
    transform: scale(0.95);
  }
  .plot-armor-report-btn:focus-visible {
    outline: 2px solid #f08c2e;
    outline-offset: 1px;
  }
  .plot-armor-report-btn.reported svg {
    fill: currentColor;
  }
  .plot-armor-report-btn.reported-error svg {
    color: #ef4f6b;
  }
  .plot-armor-report-btn.reporting {
    opacity: 0.6;
    pointer-events: none;
  }
  .plot-armor-report-btn.report-fade-out {
    opacity: 0;
  }

  /* Only the icon until it is pointed at. */
  .plot-armor-report-btn--icon:not(:hover, .is-pointed, :focus-visible, .reporting, .reported) {
    padding: 0 4px;
    gap: 0;
  }
  .plot-armor-report-btn--icon:not(:hover, .is-pointed, :focus-visible, .reporting, .reported) .plot-armor-report-btn-text {
    grid-template-columns: 0fr;
    opacity: 0;
  }

  /* Out of the layout, so showing it moves nothing. Grows to the left. */
  .plot-armor-report-btn--float {
    position: absolute;
    right: 0;
    margin: 0;
    z-index: 5;
  }
  .plot-armor-report-btn--float:not(:hover, .is-pointed, :focus-visible, .reporting) {
    background-color: var(--pa-bg);
  }

  /* Always just the icon, with the words in a bubble above it. For rows without room, as on X. */
  .plot-armor-report-btn--tip {
    padding: 0 4px;
    gap: 0;
    max-width: none;
  }
  .plot-armor-report-btn--tip .plot-armor-report-btn-text {
    position: absolute;
    right: 0;
    bottom: calc(100% + 5px);
    width: max-content;
    padding: 3px 9px 5px;
    border-radius: 6px;
    color: #f3e7d6;
    background: var(--pa-tape);
    box-shadow: var(--pa-tape-edge);
    pointer-events: none;
    transition: opacity 0.18s ease, transform var(--pa-open);
  }
  .plot-armor-report-btn--tip-right .plot-armor-report-btn-text {
    right: auto;
    left: 0;
  }
  .plot-armor-report-btn--tip-below .plot-armor-report-btn-text {
    top: calc(100% + 5px);
    bottom: auto;
  }
  .plot-armor-report-btn--tip:not(:hover, .is-pointed, :focus-visible, .reporting, .reported) .plot-armor-report-btn-text {
    opacity: 0;
    transform: translateY(4px);
  }
  /* "Undo" is in the bubble, so a click on the words has to count. */
  .plot-armor-report-btn--tip.reported .plot-armor-report-btn-text {
    pointer-events: auto;
  }

  /* The size of Reddit's own icons in a comment's row. */
  .plot-armor-report-btn--comment {
    height: 28px;
    margin: 0;
  }
  .plot-armor-report-btn--comment svg {
    width: 16px;
    height: 16px;
  }

  @keyframes plot-armor-fade-in {
    from { opacity: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .plot-armor-report-btn,
    .plot-armor-report-btn::before,
    .plot-armor-report-btn-text,
    .plot-armor-report-btn--tip .plot-armor-report-btn-text,
    .plot-armor-report-btn--tip .plot-armor-report-btn-text::before {
      animation: none;
      transition: none;
    }
  }
`;

function injectStyles() {
  if (document.getElementById("plot-armor-semantic-style")) return;

  const parent = document.head || document.documentElement;
  if (!parent) return;

  const style = document.createElement("style");
  style.id = "plot-armor-semantic-style";
  style.textContent = `
    .${BLUR_CLASS} {
      position: relative !important;
      /* Keeps the label below the page's own sticky bars. */
      isolation: isolate;
      min-height: 2em;
      pointer-events: none;
    }

    /* The reply box in an opened X post stays usable. The post itself is under the cover. */
    article.${BLUR_CLASS}:has([data-composer]) {
      pointer-events: auto;
    }

    /* X/Twitter: full-bleed veil + backdrop-filter obscures media reliably. */
    .plot-armor-x-veil {
      position: absolute;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      border-radius: inherit;
      background: rgba(127, 127, 127, 0.1);
      backdrop-filter: blur(16px) saturate(0.8);
      -webkit-backdrop-filter: blur(16px) saturate(0.8);
    }

    /* YouTube reuses its nodes, so they are blurred where they are instead of being wrapped. */
    .plot-armor-in-place {
      min-height: 34px;
      overflow: clip !important;
    }

    /* Video tiles: thumbnails need more than text does. */
    :is(${YOUTUBE_CARD_SELECTOR}).plot-armor-in-place {
      --pa-blur: 20px;
    }

    .plot-armor-in-place > :not(.plot-armor-intercept, .${OVERLAY_CLASS}) {
      filter: blur(var(--pa-blur, 10px)) saturate(0.8) !important;
      pointer-events: none !important;
      user-select: none !important;
    }

    .plot-armor-blur-wrapper {
      filter: blur(8px) saturate(0.8);
      opacity: 0.85;
      pointer-events: auto;
      user-select: none;
      cursor: pointer;
      transition: filter 0.2s ease, opacity 0.2s ease;
    }

    .plot-armor-intercept {
      position: absolute;
      inset: 0;
      z-index: 2147483646;
      cursor: pointer;
      background: transparent;
      pointer-events: auto;
    }

    .${OVERLAY_CLASS} {
      all: initial;
      position: absolute;
      /* Centred without a transform: that can land on half a pixel, which blurs the words. */
      top: calc(min(50%, 180px) - 16px);
      left: 0;
      right: 0;
      width: fit-content;
      margin: 0 auto;
      z-index: 2147483647;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      height: 32px;
      max-width: calc(100% - 8px);
      overflow: hidden;
      border-radius: 6px;
      background: #1c1714;
      box-shadow: 0 0 0 1px rgba(255, 220, 180, 0.18), 0 3px 10px rgba(0, 0, 0, 0.3);
      color: #f3e7d6;
      font: 600 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
      white-space: nowrap;
      cursor: pointer;
      pointer-events: auto;
      user-select: none;
    }

    /* Made to look like the label of a VHS tape: stripes, title, play key. */
    .${OVERLAY_CLASS}::before {
      content: "";
      flex: none;
      align-self: stretch;
      width: 20px;
      background: ${TAPE_STRIPES};
    }

    .${OVERLAY_CLASS}:focus-visible {
      outline: 2px solid #f08c2e;
      outline-offset: 2px;
    }

    .plot-armor-overlay-text {
      min-width: 0;
      padding: 0 12px;
      overflow: hidden;
      text-overflow: ellipsis;
      line-height: 1.4;
    }

    .plot-armor-overlay-text::after,
    .plot-armor-overlay-cta::after {
      content: attr(data-label);
    }

    .plot-armor-overlay-cta {
      flex: none;
      display: flex;
      align-items: center;
      align-self: stretch;
      gap: 6px;
      padding: 0 12px;
      background: #f3e7d6;
      color: #1c1714;
      line-height: 1.4;
      transition: background-color 0.12s ease;
    }

    .plot-armor-overlay-cta::before {
      content: "";
      border: solid transparent;
      border-width: 5px 0 5px 8px;
      border-left-color: currentColor;
    }

    .${OVERLAY_CLASS}:hover .plot-armor-overlay-cta,
    .${BLUR_CLASS}:hover > .${OVERLAY_CLASS} .plot-armor-overlay-cta {
      background: #ffc857;
    }

    /* Video tiles can be as narrow as a phone's half screen: leave the room to the title. */
    :is(${YOUTUBE_CARD_SELECTOR}) > .${OVERLAY_CLASS}::before {
      width: 12px;
    }

    :is(${YOUTUBE_CARD_SELECTOR}) > .${OVERLAY_CLASS} > span {
      padding: 0 8px;
    }

    ${REPORT_BUTTON_CSS}
  `;
  parent.appendChild(style);
}

function ensureContainerPosition(container) {
  const computed = getComputedStyle(container);
  if (computed.position === "static") {
    container.style.position = "relative";
  }
}

function isRedditCommentContainer(container) {
  if (!(container instanceof Element)) return false;
  return (
    container.matches(REDDIT_COMMENT_SELECTOR) ||
    String(container.getAttribute("thingid") || "").startsWith("t1_") ||
    String(container.id || "").startsWith("comment-thing-")
  );
}

/** Comment copy lives in slot="comment" (shreddit); blur/reveal should target that, not the whole card. */
function findRedditCommentBody(container) {
  if (!(container instanceof Element) || !isRedditHost() || !isRedditCommentContainer(container)) {
    return null;
  }

  const hasCopy = (el) => el instanceof Element && collapseWhitespace(el.innerText).length >= 5;

  const slotted = container.querySelector(':scope > [slot="comment"]');
  if (slotted instanceof Element) {
    const rtjson = slotted.querySelector('[id$="-comment-rtjson-content"], [id$="-post-rtjson-content"]');
    if (hasCopy(rtjson)) return rtjson;
    if (hasCopy(slotted)) return slotted;
  }

  const directRtjson = container.querySelector(
    ':scope [id$="-comment-rtjson-content"], :scope [id$="-post-rtjson-content"]'
  );
  return hasCopy(directRtjson) ? directRtjson : null;
}

function getPlotArmorBlurSurface(container) {
  if (!(container instanceof Element)) return container;
  if (isYouTubeHost() && container.matches(YOUTUBE_COMMENT_SELECTOR)) {
    // Only the comment itself: the name, likes and replies stay usable.
    return container.querySelector("#expander") || container.querySelector("#content-text") || container;
  }
  return findRedditCommentBody(container) || container;
}

function resolvePlotArmorContainer(el) {
  if (!(el instanceof Element)) return el;
  if (isYouTubeHost()) {
    // Tiles can hold other tiles: only the outer one is checked, so it stands for everything inside.
    let outer = el;
    for (let hit = el.closest(getCandidateSelector()); hit; hit = hit.parentElement?.closest(getCandidateSelector())) {
      outer = hit;
    }
    return outer;
  }
  if (isRedditCommentContainer(el)) return el;
  const commentRoot = el.closest(REDDIT_COMMENT_SELECTOR);
  if (commentRoot instanceof Element && findRedditCommentBody(commentRoot) === el) {
    return commentRoot;
  }
  if (isRedditHost()) {
    const post = el.closest("shreddit-post");
    if (post instanceof Element) return post;
    if (el.matches("article")) {
      const nestedPost = el.querySelector(":scope > shreddit-post, shreddit-post");
      if (nestedPost instanceof Element) return nestedPost;
    }
  }
  return el;
}

function findRedditFeedWrapper(post) {
  if (!(post instanceof Element) || !post.matches("shreddit-post")) return null;
  const parentArticle = post.parentElement?.closest?.("article[data-post-id], article");
  if (!(parentArticle instanceof Element)) return null;
  if (parentArticle.querySelector("shreddit-post") !== post) return null;
  return parentArticle;
}

function stripPlotArmorBlurShell(container) {
  if (!(container instanceof Element)) return;
  const blurSurface = getPlotArmorBlurSurface(container);
  blurSurface.classList.remove(BLUR_CLASS, "plot-armor-in-place");
  blurSurface.removeAttribute("data-plot-armor-blurred");
  container.classList.remove(BLUR_CLASS);
  container.removeAttribute("data-plot-armor-blurred");

  blurSurface.querySelector(`:scope > .${OVERLAY_CLASS}`)?.remove();
  blurSurface.querySelector(":scope > .plot-armor-x-veil")?.remove();
  blurSurface.querySelector(":scope > .plot-armor-intercept")?.remove();

  // Unwrap blurred content back into the blur surface.
  // No-op when the host-blur path was used (e.g. X) since there is no wrapper.
  const wrapper = blurSurface.querySelector(":scope > .plot-armor-blur-wrapper");
  if (wrapper) {
    while (wrapper.firstChild) blurSurface.insertBefore(wrapper.firstChild, wrapper);
    wrapper.remove();
  }
}

function syncRedditFeedWrapperState(post) {
  if (!(post instanceof Element) || !post.matches("shreddit-post")) return;
  const wrapper = findRedditFeedWrapper(post);
  if (!(wrapper instanceof Element)) return;
  wrapper.setAttribute(USER_REVEALED_ATTR, "1");
  wrapper.setAttribute(PROCESSED_ATTR, "1");
  cancelPendingEvaluation(wrapper);
  rememberUserReveal(wrapper);
  stripPlotArmorBlurShell(wrapper);
}

function appendInlineReportButton(target, reportBtn) {
  if (!(target instanceof Element)) {
    target.appendChild(reportBtn);
    return;
  }
  const lastParagraph = target.querySelector(":scope p:last-of-type");
  if (lastParagraph) {
    if (!/\s$/.test(lastParagraph.textContent || "")) {
      lastParagraph.appendChild(document.createTextNode(" "));
    }
    lastParagraph.appendChild(reportBtn);
    return;
  }
  target.appendChild(reportBtn);
}

/**
 * Inject at the end of the last text-bearing child so the button flows
 * naturally after the last word without overlapping anything.
 */
function appendReportButtonAfterContent(container, reportBtn) {
  const lastTextChild = Array.from(container.childNodes)
    .reverse()
    .find((n) => n.nodeType === Node.ELEMENT_NODE || (n.nodeType === Node.TEXT_NODE && n.textContent.trim()));
  if (lastTextChild && lastTextChild.nodeType === Node.ELEMENT_NODE) {
    lastTextChild.appendChild(reportBtn);
  } else {
    container.appendChild(reportBtn);
  }
}

const PLOT_ARMOR_SHADOW_STYLE_ID = "plot-armor-shadow-style";

function ensurePlotArmorStylesInRoot(root) {
  if (!(root instanceof ShadowRoot) || root.getElementById(PLOT_ARMOR_SHADOW_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = PLOT_ARMOR_SHADOW_STYLE_ID;
  style.textContent = REPORT_BUTTON_CSS;
  root.appendChild(style);
}

function getRedditPlacementRoots(container) {
  const roots = [];
  const seen = new Set();
  const add = (node) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    roots.push(node);
  };

  const post = container.matches?.("shreddit-post") ? container : container.closest("shreddit-post");
  const comment = isRedditCommentContainer(container) ? container : null;

  add(container);
  if (post) {
    add(post);
    if (post.shadowRoot) add(post.shadowRoot);
  }
  if (comment) add(comment);

  return roots;
}

function queryRedditDeep(container, selector) {
  for (const root of getRedditPlacementRoots(container)) {
    if (typeof root.querySelector !== "function") continue;
    const direct = root.querySelector(selector);
    if (direct instanceof Element) return direct;
    for (const host of root.querySelectorAll("*")) {
      if (!host.shadowRoot) continue;
      const nested = host.shadowRoot.querySelector(selector);
      if (nested instanceof Element) return nested;
    }
  }
  return null;
}

/** Room the longest label needs beside a comment's icons. With less, it opens as a bubble above. */
const REDDIT_COMMENT_LABEL_WIDTH = 170;

function findRedditActionBar(container) {
  if (!(container instanceof Element) || !isRedditHost()) return null;

  const bar = queryRedditDeep(container, "rpl-action-bar");
  if (bar instanceof Element) return bar;

  const commentSlot =
    container.querySelector(':scope div[slot="actionRow"]') ||
    container.closest("shreddit-comment")?.querySelector('div[slot="actionRow"]');
  if (commentSlot instanceof Element) return commentSlot;

  return null;
}

function findRedditShareHost(actionBar) {
  if (!(actionBar instanceof Element)) return null;

  let share = actionBar.querySelector("shreddit-post-share-button");
  if (share instanceof Element) return share;

  for (const row of actionBar.querySelectorAll("shreddit-comment-action-row")) {
    share = row.querySelector("shreddit-post-share-button");
    if (share instanceof Element) return share;
    if (row.shadowRoot) {
      share = row.shadowRoot.querySelector("shreddit-post-share-button");
      if (share instanceof Element) return share;
    }
  }

  return null;
}

/**
 * Puts the button at the end of a comment's own icons. Those sit in a row inside Reddit's
 * element, so a button next to that element would drop to the line below.
 */
function placeInRedditCommentRow(row, reportBtn) {
  reportBtn.slot = "overflow";
  reportBtn.classList.add("plot-armor-report-btn--comment");
  row.appendChild(reportBtn);
  const rowRect = row.getBoundingClientRect();
  const rect = reportBtn.getBoundingClientRect();
  const isRightToLeft = getComputedStyle(row).direction === "rtl";
  const room = isRightToLeft ? rect.right - rowRect.left : rowRect.right - rect.left;
  if (room < REDDIT_COMMENT_LABEL_WIDTH) {
    reportBtn.classList.remove("plot-armor-report-btn--icon");
    reportBtn.classList.add("plot-armor-report-btn--tip");
  }
}

function placeRedditReportButton(container, reportBtn) {
  if (reportBtn.isConnected) return true;

  const actionBar = findRedditActionBar(container);
  if (!(actionBar instanceof Element)) return false;

  const commentRow = actionBar.querySelector("shreddit-comment-action-row");
  // Still loading: its icons are not there yet, so try again in a moment.
  if (commentRow && !commentRow.shadowRoot) return false;

  actionBar.querySelectorAll(".plot-armor-report-btn").forEach((btn) => btn.remove());

  const root = actionBar.getRootNode();
  if (root instanceof ShadowRoot) ensurePlotArmorStylesInRoot(root);

  if (commentRow?.shadowRoot.querySelector('slot[name="overflow"]')) {
    placeInRedditCommentRow(commentRow, reportBtn);
    return true;
  }

  const shareHost = findRedditShareHost(actionBar);
  if (shareHost instanceof Element) {
    shareHost.insertAdjacentElement("afterend", reportBtn);
  } else {
    const msAuto = actionBar.querySelector(".ms-auto");
    if (msAuto instanceof Element) {
      msAuto.insertAdjacentElement("beforebegin", reportBtn);
    } else {
      actionBar.appendChild(reportBtn);
    }
  }

  return reportBtn.isConnected;
}

function scheduleRedditReportButtonPlacement(container, reportBtn, fallback) {
  const prior = pendingRedditReportSessions.get(container);
  if (prior) prior.cancel();

  let attempts = 0;
  let settled = false;
  let observer = null;
  let intervalId = null;
  let timeoutId = null;

  /** Returns false when the session was already settled. */
  const settle = () => {
    if (settled) return false;
    settled = true;
    if (observer) observer.disconnect();
    if (intervalId) clearInterval(intervalId);
    if (timeoutId) clearTimeout(timeoutId);
    if (pendingRedditReportSessions.get(container) === session) {
      pendingRedditReportSessions.delete(container);
    }
    return true;
  };
  const session = { cancel: settle };
  pendingRedditReportSessions.set(container, session);

  const finish = (useFallback) => {
    if (!settle()) return;
    if (useFallback && !observersStopped && !reportBtn.isConnected) fallback();
  };

  const tryPlace = () => {
    if (observersStopped) settle();
    if (settled || !container.isConnected) return;
    if (placeRedditReportButton(container, reportBtn)) {
      finish(false);
      return;
    }
    attempts += 1;
    if (attempts >= 30) finish(true);
  };

  const watchTarget = container.closest("shreddit-post") || container;
  if (watchTarget instanceof Element) {
    observer = new MutationObserver(tryPlace);
    observer.observe(watchTarget, { childList: true, subtree: true });
    if (watchTarget.shadowRoot) {
      observer.observe(watchTarget.shadowRoot, { childList: true, subtree: true });
    }
  }

  intervalId = setInterval(tryPlace, 200);
  timeoutId = setTimeout(() => finish(true), 5000);

  requestAnimationFrame(tryPlace);
}

function appendRedditReportButtonFallback(container, reportBtn, onRedditComment, blurSurface) {
  if (onRedditComment) {
    appendInlineReportButton(findRedditCommentBody(container) || blurSurface, reportBtn);
    return;
  }
  appendReportButtonAfterContent(container, reportBtn);
}

/**
 * X's action row, and the first of the small icons at its right end.
 * Only the share button is labelled on every post: the first posts of a freshly loaded page lack the other labels.
 */
function findXActionRow(article) {
  const share = Array.from(article.querySelectorAll('[data-engagement-action="share"]')).pop();
  const { row, firstIcon } = share
    ? { row: share.parentElement.parentElement, firstIcon: share.parentElement }
    : findOldXActionRow(article);
  if (!row) return null;
  const isRtl = getComputedStyle(row).direction === "rtl";
  return { row, firstIcon, isRtl, gap: firstIcon && findXWideGap(getXRowCells(row, firstIcon), isRtl) };
}

/** The cells of an action row, from `first` on. */
function getXRowCells(row, first = null) {
  const cells = Array.from(row.children).filter(
    (cell) =>
      !cell.classList.contains("plot-armor-report-btn") && cell.getClientRects().length && cell.querySelector("button, a, svg")
  );
  return first ? cells.slice(cells.indexOf(first)) : cells;
}

/** The layout X had until 31 December 2026, in case some people still get it. */
function findOldXActionRow(article) {
  const counter =
    '[data-testid="reply"], [data-testid="retweet"], [data-testid="unretweet"], [data-testid="like"], [data-testid="unlike"], a[href*="/analytics"]';
  // The last one is this post's own row: a quoted post has none, and photos come before it.
  const row = Array.from(article.querySelectorAll('[role="group"]'))
    .filter((group) => group.querySelector('[data-testid="reply"]'))
    .pop();
  if (!row) return {};
  const cells = getXRowCells(row);
  let firstIcon = null;
  for (let i = cells.length - 1; i >= 0; i -= 1) {
    if (cells[i].matches(counter) || cells[i].querySelector(counter)) break;
    firstIcon = cells[i];
  }
  return { row, firstIcon };
}

/** An opened post spreads its small icons out, which leaves a wide gap before the last one. In the feed there is none. */
function findXWideGap(icons, isRtl) {
  if (icons.length < 2) return null;
  const [previous, last] = icons.slice(-2);
  // The cell itself is wider than the icon and count in it.
  const rects = Array.from(previous.querySelectorAll("svg"), (icon) => icon.getBoundingClientRect());
  const texts = document.createTreeWalker(previous, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (texts.nextNode()) {
    if (!texts.currentNode.data.trim()) continue;
    range.selectNodeContents(texts.currentNode);
    rects.push(range.getBoundingClientRect());
  }
  const shown = rects.filter((rect) => rect.width && rect.height);
  if (!shown.length) return null;
  const lastBox = last.getBoundingClientRect();
  const left = isRtl ? lastBox.right : Math.max(...shown.map((rect) => rect.right));
  const right = isRtl ? Math.min(...shown.map((rect) => rect.left)) : lastBox.left;
  return right - left >= REPORT_ICON_SIZE + 16 ? { middle: (left + right) / 2, last } : null;
}

/** Puts a button at its spot in X's row. Runs again when the window changes size. */
function alignXButton(article, button) {
  const isFloating = button.classList.contains("plot-armor-report-btn--float");
  // The row is measured as it is without the button.
  if (!isFloating) button.style.display = "none";
  const actions = findXActionRow(article);
  button.style.display = "";
  if (!actions) return;

  const { row, firstIcon, isRtl, gap } = actions;
  // The words open away from the edge the last icon is at.
  button.classList.toggle("plot-armor-report-btn--tip-right", isRtl);
  if (!isFloating) {
    // On a phone-width window the words would push the counts into each other.
    button.classList.toggle("plot-armor-report-btn--tip", row.clientWidth < 440);
    button.style.left = "0px";
    const next = gap ? gap.last : firstIcon;
    if (button.parentElement !== row || button.nextElementSibling !== next) row.insertBefore(button, next);
    // The other buttons just made room for it, so the gap has moved.
    const newGap = gap && findXActionRow(article).gap;
    if (newGap) {
      const box = button.getBoundingClientRect();
      button.style.left = `${Math.round(newGap.middle - (box.left + box.right) / 2)}px`;
    }
    return;
  }
  const box = row.getBoundingClientRect();
  let fromEnd = 0;
  if (gap) {
    fromEnd = (isRtl ? gap.middle - box.left : box.right - gap.middle) - REPORT_ICON_SIZE / 2;
  } else if (firstIcon) {
    const icon = firstIcon.getBoundingClientRect();
    // In a spread-out cell the icon is at the start, on the right when the page reads right to left.
    fromEnd = (isRtl ? icon.right - box.left : box.right - icon.left) + 6;
  }
  button.style[isRtl ? "left" : "right"] = `${Math.max(0, Math.round(fromEnd))}px`;
  button.style[isRtl ? "right" : "left"] = "auto";
}

/** The spots are in pixels, so they are worked out again when the window changes size. */
function setupXResize() {
  if (!isXHost()) return;
  window.addEventListener("resize", () => {
    if (observersStopped) return;
    document.querySelectorAll(".plot-armor-report-btn").forEach((button) => {
      const post = button.closest(getCandidateSelector());
      if (post) alignXButton(post, button);
    });
  });
}

/** Text and background colours that fit the page around `near`, whatever theme it uses. */
function applyPageTheme(button, near) {
  let color = "";
  for (let node = near; node && !color; node = node.parentElement) {
    const background = getComputedStyle(node).backgroundColor;
    if (/^rgb\(/.test(background)) color = background;
  }
  if (!color) color = "rgb(255, 255, 255)";
  const [r, g, b] = color.match(/[\d.]+/g).map(Number);
  button.dataset.paTheme = r * 0.299 + g * 0.587 + b * 0.114 < 128 ? "dark" : "light";
  button.style.setProperty("--pa-bg", color);
}

function floatReportButton(anchor, button) {
  ensureContainerPosition(anchor);
  button.classList.add("plot-armor-report-btn--float");
  anchor.appendChild(button);
}

const REPORT_ICON_SIZE = 24;
/** The bubble with the words, and the gap to its icon. */
const REPORT_BUBBLE_HEIGHT = 34;

/** YouTube tiles have no button row, so the icon goes to the first of these spots that covers nothing. */
function placeYouTubeTileButton(container, button) {
  button.classList.remove("plot-armor-report-btn--icon");
  button.classList.add("plot-armor-report-btn--tip");

  const box = container.getBoundingClientRect();
  const visibleRects = (selector) =>
    Array.from(container.querySelectorAll(selector), (el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
  // The frames count too: a picture that is still loading has no size.
  const picture = visibleRects("img, ytd-thumbnail, yt-thumbnail-view-model").sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  // The three dots. Their names depend on the language and on the kind of tile. The player's buttons lie on the picture.
  const menu = visibleRects("button")
    .filter((r) => r.width === r.height && r.width <= 48 && !(picture && overlaps(r, picture)))
    .pop();

  const spotAt = (left, top) => ({ left, top, right: left + REPORT_ICON_SIZE, bottom: top + REPORT_ICON_SIZE });
  const spots = [];
  const taken = [];
  const isUnderPicture = !picture || !menu || menu.top >= picture.bottom - 8;
  if (menu) {
    const middle = (menu.left + menu.right - REPORT_ICON_SIZE) / 2;
    const center = (menu.top + menu.bottom) / 2;
    taken.push({ left: middle + 6, right: middle + REPORT_ICON_SIZE - 6, top: center - 12, bottom: center + 12 });
    // The dots are much smaller than their button, so its empty edge can be shared.
    const edge = (menu.height - REPORT_ICON_SIZE) / 2;
    const top = Math.max(menu.bottom - edge, Math.min(menu.bottom, box.bottom - REPORT_ICON_SIZE));
    // With a one-line title it sticks out a little, into the gap below the tile. Lists have no such gap.
    const spare = picture && isUnderPicture ? 8 : 0;
    if (top + REPORT_ICON_SIZE <= box.bottom + spare) spots.push(spotAt(middle, top));
    const isMenuOnRight = middle > box.left + box.width / 2;
    spots.push(spotAt(isMenuOnRight ? menu.left + edge - REPORT_ICON_SIZE : menu.right - edge, menu.top + edge));
  }
  const corners = [box.right - REPORT_ICON_SIZE, box.left].map((left) => spotAt(left, box.bottom - REPORT_ICON_SIZE));
  if (getComputedStyle(container).direction === "rtl") corners.reverse();
  spots.push(...corners);

  const texts = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (texts.nextNode()) {
    if (!texts.currentNode.data.trim()) continue;
    range.selectNodeContents(texts.currentNode);
    // The lines a long title is cut off at still have a place, below its element.
    const shown = texts.currentNode.parentElement.getBoundingClientRect();
    taken.push(...Array.from(range.getClientRects()).filter((rect) => overlaps(rect, shown)));
  }
  // Never on the picture: YouTube plays its preview over it, which would hide the button from the pointer.
  const offPicture = spots.filter((candidate) => !picture || !overlaps(candidate, picture));
  const spot = offPicture.find((candidate) => !taken.some((rect) => overlaps(candidate, rect))) || offPicture[0] || spots[0];

  // Held at the nearest edges, so it stays put when the tile changes size.
  const isOnLeft = spot.left < box.left + box.width / 2;
  const top = spot.top - box.top - container.clientTop;
  const left = spot.left - box.left - container.clientLeft;
  const right = container.clientWidth - left - REPORT_ICON_SIZE;
  const bottom = container.clientHeight - top - REPORT_ICON_SIZE;
  Object.assign(button.style, {
    left: isOnLeft ? `${Math.round(left)}px` : "auto",
    right: isOnLeft ? "auto" : `${Math.round(right)}px`,
    top: isUnderPicture ? "auto" : `${Math.round(top)}px`,
    bottom: isUnderPicture ? `${Math.round(bottom)}px` : "auto",
  });
  // The words open towards the middle, so they stay on the tile.
  button.classList.toggle("plot-armor-report-btn--tip-right", isOnLeft);
  button.classList.toggle("plot-armor-report-btn--tip-below", top < REPORT_BUBBLE_HEIGHT && top < bottom);
  floatReportButton(container, button);
}

/**
 * Puts a report button where the site keeps its own post buttons.
 * `isQuiet` marks the one shown while pointing at a post, which must not move the page around.
 */
function placeReportButton(container, button, { isQuiet = false } = {}) {
  applyPageTheme(button, container);

  if (isXHost()) {
    const actions = findXActionRow(container);
    if (!actions) {
      floatReportButton(container, button);
      button.style.bottom = "4px";
    } else if (isQuiet) {
      // Opening sideways would cover the like button.
      button.classList.replace("plot-armor-report-btn--icon", "plot-armor-report-btn--tip");
      floatReportButton(actions.row, button);
      button.style.top = "50%";
      button.style.marginTop = "-12px";
      alignXButton(container, button);
    } else {
      button.style.margin = "-2px 4px";
      alignXButton(container, button);
    }
    return;
  }

  if (isYouTubeHost()) {
    if (container.matches(YOUTUBE_COMMENT_SELECTOR)) {
      const toolbar = container.querySelector("#toolbar");
      if (toolbar) {
        toolbar.appendChild(button);
        return;
      }
    }
    placeYouTubeTileButton(container, button);
    return;
  }

  if (isRedditHost()) {
    if (isQuiet) {
      placeRedditReportButton(container, button);
      return;
    }
    // Prefer the post/comment action row beside Share; fall back to inline copy.
    const isComment = isRedditCommentContainer(container);
    scheduleRedditReportButtonPlacement(container, button, () => {
      appendRedditReportButtonFallback(container, button, isComment, getPlotArmorBlurSurface(container));
    });
    return;
  }

  if (isQuiet) {
    floatReportButton(container, button);
    button.style.top = "0";
  } else {
    appendReportButtonAfterContent(container, button);
  }
}

function createReportButton(label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "plot-armor-report-btn";
  const text = document.createElement("span");
  text.className = "plot-armor-report-btn-text";
  button.append(buildShieldIcon(), text);
  setReportButtonState(button, label);
  return button;
}

function setReportButtonState(button, label, ...states) {
  button.querySelector(".plot-armor-report-btn-text").dataset.label = label;
  button.setAttribute("aria-label", label);
  button.classList.remove("reporting", "reported", "reported-error");
  button.classList.add(...states);
}

/** Report buttons, with their post, what a click on them does and when they were made. */
const reportButtons = new Map();
/** Reddit can take 5 seconds to make room for a button. One that is off the page after this is gone. */
const REPORT_BUTTON_PLACEMENT_MS = 6000;
let isWatchingCoveredButtons = false;

function forgetRemovedReportButtons() {
  for (const [button, { createdAt }] of reportButtons) {
    if (!button.isConnected && Date.now() - createdAt > REPORT_BUTTON_PLACEMENT_MS) reportButtons.delete(button);
  }
}

/**
 * The report button under the pointer when a link as big as the post lies on top of it,
 * so the button itself gets no hover and no click.
 */
function findCoveredReportButton(event) {
  if (observersStopped) return null;
  const path = event.composedPath();
  const link = path.find((node) => node instanceof Element && node.matches("a"));
  if (!link) return null;
  for (const [button, { container }] of reportButtons) {
    // A link of another post, or of a popup on top of the page, keeps its clicks.
    const post = container.closest("shreddit-post, shreddit-comment, article") || container;
    if (!button.isConnected || path.includes(button) || !path.includes(post)) continue;
    const covers = (outer, x, y) => x >= outer.left && x <= outer.right && y >= outer.top && y <= outer.bottom;
    const rect = button.getBoundingClientRect();
    const cover = link.getBoundingClientRect();
    if (
      rect.width > 0 &&
      covers(rect, event.clientX, event.clientY) &&
      // Only the height: a button that opens up while pointed at can stick out at the side.
      rect.top >= cover.top &&
      rect.bottom <= cover.bottom &&
      cover.height >= rect.height * 2
    )
      return button;
  }
  return null;
}

function watchCoveredReportButtons() {
  if (isWatchingCoveredButtons) return;
  isWatchingCoveredButtons = true;
  document.addEventListener(
    "pointermove",
    (event) => {
      if (!reportButtons.size) return;
      const pointed = findCoveredReportButton(event);
      for (const button of reportButtons.keys()) button.classList.toggle("is-pointed", button === pointed);
    },
    { passive: true, capture: true }
  );
  document.addEventListener(
    "click",
    (event) => {
      const button = event.button === 0 && reportButtons.size ? findCoveredReportButton(event) : null;
      if (!button) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      reportButtons.get(button).onClick();
    },
    { capture: true }
  );
  // The page can move away from a pointer that stays still or leaves.
  const unpoint = () => reportButtons.forEach((_, button) => button.classList.remove("is-pointed"));
  document.addEventListener("scroll", unpoint, { passive: true, capture: true });
  document.documentElement.addEventListener("pointerleave", unpoint, { passive: true });
}

/** Runs before the site's own click handling, which would open the post. */
function onReportButtonClick(container, button, handler) {
  const onClick = () => {
    if (!button.classList.contains("reporting")) handler();
  };
  forgetRemovedReportButtons();
  reportButtons.set(button, { container, onClick, createdAt: Date.now() });
  watchCoveredReportButtons();
  button.addEventListener(
    "click",
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      onClick();
    },
    { capture: true }
  );
}

function dismissReportButton(button, holdMs) {
  setTimeout(() => {
    button.classList.add("report-fade-out");
    setTimeout(() => button.remove(), 250);
  }, holdMs);
}

/** Offered for a while after the user reveals a post. */
function showNotSpoilerButton(container, meta) {
  const button = createReportButton("Not a spoiler?");
  button.title = "Tell Plot Armor it should not have hidden this";
  const revealKey = getRevealKey(container);
  if (revealKey) button.dataset.paRevealKey = revealKey;

  let autoRemoveTimer;
  const removeLater = (delay) => {
    autoRemoveTimer = setTimeout(() => {
      // Not from under the pointer.
      if (reportButtons.has(button) && button.matches(":hover, .is-pointed, :focus-visible")) removeLater(2000);
      else button.remove();
    }, delay);
  };
  removeLater(10000);
  const finish = (label, holdMs, ...states) => {
    setReportButtonState(button, label, ...states);
    dismissReportButton(button, holdMs);
  };
  const showSendFailure = () => finish("Couldn't send", 1800, "reported", "reported-error");
  let isClicked = false;

  onReportButtonClick(container, button, () => {
    // It stays on the page for a moment after the report is sent.
    if (isClicked) return;
    isClicked = true;
    clearTimeout(autoRemoveTimer);
    setReportButtonState(button, "Sending…", "reporting");
    void sendExtensionMessage({
      type: "REPORT_FALSE_POSITIVE",
      text: extractContainerText(container).slice(0, 500),
      ...meta,
      url: location.href,
    })
      .then((response) => {
        if (response?.ok) finish("Thanks, saved", 2500, "reported");
        else showSendFailure();
      })
      .catch(showSendFailure);
  });
  placeReportButton(container, button);
}

/** The one "This was a spoiler" button on the page, on the post being pointed at. */
let missedReport = { container: null, button: null };
/** Reports are sent after 10 minutes (MISSED_REPORT_HOLD_MS in background.js) and cannot be undone then. */
const MISSED_REPORT_UNDO_MS = 9 * 60 * 1000;
/** Posts already reported as missed, so the report can be taken back. */
const missedReportIds = new WeakMap();

function clearMissedSpoilerButton() {
  missedReport.button?.remove();
  missedReport = { container: null, button: null };
}

function canReportMissedSpoiler(container) {
  const verdict = lastVerdicts.get(container);
  if (!verdict || verdict.reason === "no-active-shows") return false;
  if (getPlotArmorBlurSurface(container).classList.contains(BLUR_CLASS)) return false;
  // The page's own video title and description have no room for one.
  if (isYouTubeHost() && !container.matches(`${YOUTUBE_COMMENT_SELECTOR}, ${YOUTUBE_CARD_SELECTOR}`)) return false;
  // A post the user revealed was caught, so there is nothing to report.
  return !wasPlotArmorUserRevealed(container);
}

function showMissedSpoilerButton(container) {
  const text = extractContainerText(container);
  const button = createReportButton("This was a spoiler");
  button.classList.add("plot-armor-report-btn--icon");
  const canUndo = (reported) => Date.now() - reported.savedAt < MISSED_REPORT_UNDO_MS;
  const render = () => {
    const reported = missedReportIds.get(container);
    if (reported?.text === text) setReportButtonState(button, canUndo(reported) ? "Saved · Undo" : "Saved", "reported");
    else setReportButtonState(button, "This was a spoiler");
  };
  render();

  onReportButtonClick(container, button, () => {
    const reported = missedReportIds.get(container);
    const isUndo = reported?.text === text;
    if (isUndo && !canUndo(reported)) {
      render();
      return;
    }
    const { reason = "", source = "", matchedShow = "", confidence = null } = lastVerdicts.get(container) || {};
    setReportButtonState(button, isUndo ? "Removing…" : "Saving…", "reporting");
    const message = isUndo
      ? { type: "DELETE_REPORTS", list: "missed_spoilers", ids: [reported.id] }
      : {
          type: "REPORT_MISSED_SPOILER",
          text: text.slice(0, 500),
          context: getPrecedingContext(container),
          url: location.href,
          show: matchedShow,
          reason,
          source,
          confidence,
        };
    void sendExtensionMessage(message)
      .then((response) => {
        if (!response?.ok) throw new Error(response?.error || "no reply");
        if (isUndo) missedReportIds.delete(container);
        else missedReportIds.set(container, { id: response.data.id, text, savedAt: Date.now() });
        render();
      })
      .catch(() =>
        setReportButtonState(button, isUndo ? "Couldn't remove" : "Couldn't save", "reported", "reported-error")
      );
  });
  missedReport = { container, button };
  placeReportButton(container, button, { isQuiet: true });
}

function setupMissedSpoilerButton() {
  const candidateSelector = getCandidateSelector();
  const onPoint = (event) => {
    if (observersStopped || !(event.target instanceof Element)) return;
    const hit = event.target.closest(candidateSelector);
    const container = hit ? resolvePlotArmorContainer(hit) : null;
    // Also when it found no place: trying again on every move would be slow.
    if (container && container === missedReport.container) return;
    clearMissedSpoilerButton();
    if (container && canReportMissedSpoiler(container)) showMissedSpoilerButton(container);
  };
  document.addEventListener("pointerover", onPoint, { passive: true, capture: true });
  document.addEventListener("focusin", onPoint, { passive: true, capture: true });
}

function parseRedditThingIdFromTracking(el) {
  if (!(el instanceof Element)) return null;
  const raw = el.getAttribute("data-faceplate-tracking-context");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const id = parsed?.post?.id || parsed?.comment?.id;
    if (typeof id === "string" && /^t[13]_/.test(id)) return id;
  } catch (_) {
    return null;
  }
  return null;
}

function redditPermalinkPath(permalink) {
  const path = permalink.startsWith("http") ? new URL(permalink, location.origin).pathname : permalink;
  return path.split("?")[0];
}

/** Names a post that the page may rebuild or reuse, so a reveal is remembered for the right one. */
function getRevealKey(container) {
  if (isYouTubeHost()) {
    const logical = resolvePlotArmorContainer(container);
    return extractContainerText(logical) ? `yt:${getYouTubeContent(logical)}` : null;
  }
  return getRedditRevealKey(container);
}

function getRedditRevealKey(container) {
  if (!isRedditHost() || !(container instanceof Element)) return null;
  const logical = resolvePlotArmorContainer(container);
  const post =
    logical.matches("shreddit-post") ? logical : logical.closest("shreddit-post");
  const wrapper = post instanceof Element ? findRedditFeedWrapper(post) : null;

  const postId =
    post?.getAttribute("post-id") ||
    post?.getAttribute("data-post-id") ||
    wrapper?.getAttribute("data-post-id") ||
    wrapper?.getAttribute("post-id") ||
    logical.getAttribute("post-id") ||
    logical.getAttribute("data-post-id") ||
    logical.getAttribute("itemid");
  if (postId && /^t[13]_/.test(postId)) return postId;

  const thingid = logical.getAttribute("thingid");
  if (thingid && /^t[13]_/.test(thingid)) return thingid;

  const ancestorThingid = logical.closest("[thingid]")?.getAttribute("thingid");
  if (ancestorThingid && /^t[13]_/.test(ancestorThingid)) return ancestorThingid;

  const id = logical.id || logical.getAttribute("id") || "";
  if (/^t[13]_/.test(id)) return id;

  const permalinkAttr = post?.getAttribute("permalink") || logical.getAttribute("permalink");
  if (permalinkAttr && permalinkAttr.includes("/comments/")) return redditPermalinkPath(permalinkAttr);

  const trackingRoot = post || logical;
  const trackingId =
    parseRedditThingIdFromTracking(trackingRoot) ||
    parseRedditThingIdFromTracking(trackingRoot.querySelector("shreddit-post-share-button"));
  if (trackingId) return trackingId;

  if (logical.matches("shreddit-post, shreddit-comment")) {
    const permalink = logical.querySelector('a[href*="/comments/"]')?.getAttribute("href");
    if (permalink) return redditPermalinkPath(permalink);
  }

  const text = extractContainerText(logical).slice(0, 140);
  if (text.length >= 48) return `text:${text}`;

  return null;
}

function rememberUserReveal(container) {
  const key = getRevealKey(container);
  if (key) userRevealedKeys.add(key);
}

function invalidateContainerEvaluations(container) {
  if (!(container instanceof Element)) return;
  evaluationGeneration.set(container, (evaluationGeneration.get(container) || 0) + 1);
  const wrapper = container.matches("shreddit-post") ? findRedditFeedWrapper(container) : null;
  if (wrapper instanceof Element) {
    evaluationGeneration.set(wrapper, (evaluationGeneration.get(wrapper) || 0) + 1);
  }
}

function isStaleEvaluation(container, generation) {
  if (!(container instanceof Element)) return true;
  return (evaluationGeneration.get(container) || 0) !== generation;
}

function removePlotArmorReportButtonsInScope(container) {
  const logical = resolvePlotArmorContainer(container);

  const purgeRoot = (root) => {
    if (!root || typeof root.querySelectorAll !== "function") return;
    root.querySelectorAll(".plot-armor-report-btn").forEach((btn) => btn.remove());
  };

  // Purge the container first so a text-fallback key never includes a button label.
  purgeRoot(logical);
  const key = getRevealKey(logical);
  const post = logical.closest("shreddit-post");
  purgeRoot(post);
  purgeRoot(post?.shadowRoot);
  purgeRoot(logical.shadowRoot);

  if (key) {
    document.querySelectorAll(".plot-armor-report-btn").forEach((btn) => {
      if (btn.dataset.paRevealKey === key) btn.remove();
    });
  }
}

function cancelPendingEvaluation(container) {
  if (!(container instanceof Element)) return;
  queuedContainers.delete(container);
  for (let i = pendingEvaluationQueue.length - 1; i >= 0; i -= 1) {
    if (pendingEvaluationQueue[i] === container) pendingEvaluationQueue.splice(i, 1);
  }
}

function commitPlotArmorUserReveal(container) {
  const logical = resolvePlotArmorContainer(container);
  if (!(logical instanceof Element)) return;
  invalidateContainerEvaluations(logical);
  // On YouTube the same node can hold another video later, so only the text is remembered.
  if (!isYouTubeHost()) logical.setAttribute(USER_REVEALED_ATTR, "1");
  logical.setAttribute(PROCESSED_ATTR, "1");
  cancelPendingEvaluation(logical);
  rememberUserReveal(logical);
  syncRedditFeedWrapperState(logical);
}

function wasPlotArmorUserRevealed(container) {
  if (!(container instanceof Element)) return false;
  const logical = resolvePlotArmorContainer(container);
  if (logical.getAttribute(USER_REVEALED_ATTR) === "1") return true;
  const wrapper = logical.matches("shreddit-post") ? findRedditFeedWrapper(logical) : null;
  if (wrapper?.getAttribute(USER_REVEALED_ATTR) === "1") return true;
  if (!userRevealedKeys.size) return false;
  const key = getRevealKey(logical);
  return Boolean(key && userRevealedKeys.has(key));
}

function installRedditEarlyRevealGuard() {
  if (!isRedditHost() || redditEarlyRevealInstalled) return;
  redditEarlyRevealInstalled = true;
  // Document capture runs before shreddit ancestor handlers that can re-hydrate the card.
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!(event.target instanceof Element)) return;
      const hit = event.target.closest(`.${OVERLAY_CLASS}, .plot-armor-blur-wrapper, .plot-armor-intercept`);
      if (!hit) return;
      const container = plotArmorRevealNodes.get(hit);
      if (!container) return;
      commitPlotArmorUserReveal(container);
    },
    { capture: true }
  );
}

function attachAtomicReveal(node, container) {
  plotArmorRevealNodes.set(node, container);
  // Capture-phase + stopImmediatePropagation so first click reaches us before
  // the host site's own click interceptors (Reddit shreddit, X article navigation)
  // can swallow or re-render the event mid-flight (TC#15).
  const handler = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    // Before DOM peel / async SEMANTIC_CHECK resolves: blocks in-flight blur (Reddit snap-back).
    commitPlotArmorUserReveal(container);
    revealContainer(container);
  };
  node.addEventListener("click", handler, { capture: true });
}

function buildShieldIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z");
  svg.appendChild(path);
  return svg;
}

function domDepth(node) {
  let d = 0;
  let n = node;
  while (n) {
    d += 1;
    n = n.parentElement;
  }
  return d;
}

/**
 * Remove Plot Armor blur UI from `container`.
 * @param {{ skipReport?: boolean }} options — inner peels pass skipReport so only
 *   the outermost reveal adds "not a spoiler?" (avoids duplicate buttons / clicks).
 */
function revealContainer(container, options = {}) {
  const skipReport = options.skipReport === true;
  const logicalContainer = resolvePlotArmorContainer(container);
  const blurSurface = getPlotArmorBlurSurface(logicalContainer);

  // Generic hosts can stack two+ blurred nodes inside one card.
  // For comments, keep reveal local to the clicked comment.
  if (
    logicalContainer instanceof Element &&
    blurSurface === logicalContainer &&
    !isRedditCommentContainer(logicalContainer)
  ) {
    const nestedBlurred = () => Array.from(logicalContainer.querySelectorAll(`:scope .${BLUR_CLASS}`));
    let nested = nestedBlurred();
    while (nested.length) {
      nested.sort((a, b) => domDepth(b) - domDepth(a));
      revealContainer(nested[0], { skipReport: true });
      nested = nestedBlurred();
    }
  }

  // Read meta before clearing attributes.
  const show = logicalContainer.dataset.paShow || "";
  const reason = logicalContainer.dataset.paReason || "";
  const confidence = logicalContainer.dataset.paConfidence || null;
  const source = logicalContainer.dataset.paSource || "";

  stripPlotArmorBlurShell(logicalContainer);
  delete logicalContainer.dataset.paShow;
  delete logicalContainer.dataset.paReason;
  delete logicalContainer.dataset.paConfidence;
  delete logicalContainer.dataset.paSource;
  blurSurface.style.position = "";
  logicalContainer.style.position = "";
  removePlotArmorReportButtonsInScope(logicalContainer);

  // The feed card around a Reddit post can carry its own blur if it loaded first.
  const feedWrapper = findRedditFeedWrapper(logicalContainer);
  if (feedWrapper) {
    stripPlotArmorBlurShell(feedWrapper);
    feedWrapper.style.position = "";
  }

  // Only commitPlotArmorUserReveal records a user reveal. This also runs when the extension
  // removes its own blur, and recording that would leave a Reddit post unprotected for good.
  if (skipReport) return;

  // Offered after the reveal, so the user can read the post first.
  showNotSpoilerButton(logicalContainer, {
    show,
    reason,
    confidence: confidence ? Number(confidence) : null,
    source,
  });
}

/** An opened X post also holds the reply box. It can load late and grow, and so can the pictures above it. */
function keepXCoverOffReplyBox(post) {
  const [veil, intercept, label] = [".plot-armor-x-veil", ".plot-armor-intercept", `.${OVERLAY_CLASS}`].map((part) =>
    post.querySelector(`:scope > ${part}`)
  );
  const fit = () => {
    const row = post.querySelector("[data-composer]") && findXActionRow(post)?.row;
    const below = row ? post.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom - 8 : 0;
    veil.style.bottom = intercept.style.bottom = `${Math.max(0, Math.round(below))}px`;
    label.style.top = row ? `${Math.min(Math.round(veil.offsetHeight / 2), 180) - 16}px` : "";
  };
  fit();
  const resizeObserver = new ResizeObserver(() => {
    if (veil.isConnected) fit();
    else resizeObserver.disconnect();
  });
  resizeObserver.observe(post);
}

function blurContainer(container, meta = {}) {
  const logical = resolvePlotArmorContainer(container);
  const blurSurface = getPlotArmorBlurSurface(logical);
  if (blurSurface.classList.contains(BLUR_CLASS) || logical.classList.contains(BLUR_CLASS)) return;
  if (wasPlotArmorUserRevealed(logical)) {
    debugLog("skip blur: user already revealed this block");
    return;
  }
  if (missedReport.container === logical) clearMissedSpoilerButton();
  ensureContainerPosition(blurSurface);

  const redditCommentBodyOnly = blurSurface !== logical;

  if (isXHost()) {
    // X tweets are flex containers; wrapping their children collapses the
    // flex line. A full-area veil (backdrop + tint) hides media reliably;
    // filter on <article> often misses <video> / compositor quirks.
    const veil = document.createElement("div");
    veil.className = "plot-armor-x-veil";
    logical.appendChild(veil);

    const intercept = document.createElement("div");
    intercept.className = "plot-armor-intercept";
    attachAtomicReveal(intercept, logical);
    logical.appendChild(intercept);
  } else if (isYouTubeHost()) {
    blurSurface.classList.add("plot-armor-in-place");
    const intercept = document.createElement("div");
    intercept.className = "plot-armor-intercept";
    attachAtomicReveal(intercept, logical);
    blurSurface.appendChild(intercept);
  } else if (redditCommentBodyOnly) {
    // Reddit shreddit-comment: blur only slot="comment" copy, not meta/actions/replies.
    const blurWrapper = document.createElement("div");
    blurWrapper.className = "plot-armor-blur-wrapper";
    Array.from(blurSurface.childNodes).forEach((node) => blurWrapper.appendChild(node));
    attachAtomicReveal(blurWrapper, logical);
    blurSurface.appendChild(blurWrapper);
  } else {
    // Wrap ALL child nodes (including bare text nodes) in a single div so
    // the blur filter covers everything, not just element children.
    // On Reddit posts, nested comment containers must stay outside the wrapper so
    // each reply is evaluated and revealed independently.
    const blurWrapper = document.createElement("div");
    blurWrapper.className = "plot-armor-blur-wrapper";

    const isReddit = isRedditHost();
    const skippedChildren = [];

    Array.from(logical.childNodes).forEach((node) => {
      const isNestedComment =
        isReddit && node.nodeType === Node.ELEMENT_NODE && node.matches(REDDIT_COMMENT_SELECTOR);
      if (isNestedComment) {
        skippedChildren.push(node);
      } else {
        blurWrapper.appendChild(node);
      }
    });

    attachAtomicReveal(blurWrapper, logical);

    logical.appendChild(blurWrapper);
    // Re-attach nested comments after the wrapper so they remain independent.
    skippedChildren.forEach((node) => logical.appendChild(node));
  }

  blurSurface.classList.add(BLUR_CLASS);
  blurSurface.setAttribute("data-plot-armor-blurred", "1");

  const overlay = document.createElement("button");
  overlay.type = "button";
  overlay.className = OVERLAY_CLASS;
  const label = meta.matchedShow ? `${meta.matchedShow} spoiler` : "Possible spoiler";
  overlay.setAttribute("aria-label", `${label}. Show it`);

  const textEl = document.createElement("span");
  textEl.className = "plot-armor-overlay-text";
  textEl.dataset.label = label;

  const ctaEl = document.createElement("span");
  ctaEl.className = "plot-armor-overlay-cta";
  ctaEl.dataset.label = "Show";

  overlay.append(textEl, ctaEl);
  // Store meta on the element so revealContainer can attach the report button after reveal.
  logical.dataset.paShow = meta.matchedShow || "";
  logical.dataset.paReason = meta.reason || "";
  logical.dataset.paConfidence = meta.confidence ?? "";
  logical.dataset.paSource = meta.source || "";

  attachAtomicReveal(overlay, logical);
  blurSurface.appendChild(overlay);
  if (isXHost()) keepXCoverOffReplyBox(logical);

  const textLength = extractContainerText(logical).length;
  debugLog("Blur applied", { tag: logical.tagName, className: logical.className, textLength });
  void sendExtensionMessage({
    type: "BLUR_APPLIED",
    textLength,
    tagName: logical.tagName,
    className: logical.className,
    href: location.href,
  }).catch(() => {});
}

/** X/Twitter: pull "From …" / repost context lines that often sit outside the main tweet copy (TC#2). */
function extractXAttributionText(article) {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    const t = collapseWhitespace(raw);
    if (t.length < 6 || t.length > 200 || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  const pushFromLines = (root) => {
    root.querySelectorAll('span[dir="auto"], div[dir="auto"]').forEach((el) => {
      const t = collapseWhitespace(el.textContent);
      if (/^from\s+/i.test(t)) push(t);
    });
  };

  article.querySelectorAll('[data-testid="socialContext"]').forEach((n) => push(n.textContent));

  const video = article.querySelector('[data-testid="videoComponent"]');
  if (video) {
    pushFromLines(video);
    const parent = video.parentElement;
    if (parent && parent !== article) pushFromLines(parent);
  }

  return out.join(" ");
}

/** X/Twitter: quoted-tweet cards often render separately from the main tweet copy. */
function extractXQuotedTweetText(article) {
  const seen = new Set();
  const out = [];
  const push = (raw) => {
    const t = collapseWhitespace(raw);
    if (t.length < 10 || t.length > 700 || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };

  // Grouped so matches keep their priority order: tweet text, then blockquotes, then loose copy.
  const card = '[data-testid="card.wrapper"]';
  [
    `${card} [data-testid="tweetText"]`,
    `${card} blockquote, ${card} [role="blockquote"]`,
    `${card} [lang], ${card} [dir="auto"]`,
  ].forEach((selector) => {
    article.querySelectorAll(selector).forEach((n) => push(n.textContent));
  });

  return out.join(" ");
}

/** YouTube: just the words that can spoil, without view counts, dates and channel names. */
function extractYouTubeText(container) {
  const textOf = (selector) => collapseWhitespace(container.querySelector(selector)?.textContent);
  if (container.matches(YOUTUBE_COMMENT_SELECTOR)) return textOf("#content-text");
  if (container.matches(YOUTUBE_CARD_SELECTOR)) {
    return collapseWhitespace(`${textOf("#video-title") || textOf("h3")} ${textOf(".metadata-snippet-text")}`);
  }
  if (container.matches(YOUTUBE_WATCH_TITLE_SELECTOR)) return textOf("h1");
  return textOf("#description-inline-expander, ytd-text-inline-expander");
}

/** A comment's text with its video's title: the same words can be a spoiler under another video. */
function getYouTubeContent(container) {
  return `${getPrecedingContext(container)}\n${extractYouTubeText(container)}`;
}

function extractContainerText(container) {
  if (isYouTubeHost()) return extractYouTubeText(container);
  if (!isRedditHost()) {
    let text = collapseWhitespace(container.innerText);
    if (isXHost()) {
      // What the user is typing under an opened post is not part of it.
      const replyBox = collapseWhitespace(container.querySelector("[data-composer]")?.innerText);
      // It comes after the post, which may use the same words.
      const at = replyBox ? text.lastIndexOf(replyBox) : -1;
      if (at >= 0) text = collapseWhitespace(`${text.slice(0, at)} ${text.slice(at + replyBox.length)}`);
      const extra = extractXAttributionText(container);
      if (extra) text = collapseWhitespace(`${text} ${extra}`);
      const quote = extractXQuotedTweetText(container);
      if (quote) text = collapseWhitespace(`${text} ${quote}`);
    }
    return text;
  }

  // Nested replies are evaluated on their own; keep them out of the parent's text.
  const clone = container.cloneNode(true);
  clone.querySelectorAll(REDDIT_COMMENT_SELECTOR).forEach((node) => node.remove());
  // A detached clone's innerText is its textContent, which includes inline script/style source.
  clone.querySelectorAll("script, style, noscript, template").forEach((node) => node.remove());
  return collapseWhitespace(clone.innerText);
}

function debugLog(message, payload) {
  if (!DEBUG) return;
  console.info(`[Plot Armor content] ${message}`, payload || "");
}

function normalizeHeadingText(value) {
  return collapseWhitespace(value).slice(0, 80);
}

/** YouTube keeps the last video's page, hidden, while Shorts or a channel is open: that title is not theirs. */
function getYouTubeWatchTitle(container) {
  const page = container.closest("ytd-watch-flexy:not([hidden])") || (document.querySelector("ytd-watch-flexy") ? null : document);
  return collapseWhitespace(page?.querySelector(`${YOUTUBE_WATCH_TITLE_SELECTOR} h1`)?.textContent);
}

/** The title of the open Reddit thread, once its post has loaded. Feeds have none. */
function getRedditThreadTitle() {
  const postId = isRedditHost() && location.pathname.match(/\/comments\/(\w+)/)?.[1];
  const post = postId && document.getElementById(`t3_${postId}`);
  return post ? collapseWhitespace(post.getAttribute("post-title") || post.querySelector("h1")?.textContent) : "";
}

function getPrecedingContext(container) {
  if (isYouTubeHost()) {
    // "I can't believe she did that" only makes sense next to the video it is about.
    const title = getYouTubeWatchTitle(container);
    const isAboutVideo = !container.matches(`${YOUTUBE_CARD_SELECTOR}, ${YOUTUBE_WATCH_TITLE_SELECTOR}`);
    return isAboutVideo && title ? `Video title: ${title}`.slice(0, 250) : "";
  }
  let sibling = container.previousElementSibling;
  while (sibling) {
    // Stop at headings or non-text structural elements — they don't give pronoun context.
    if (/^(H[1-6]|TABLE|FIGURE|FIGCAPTION|NAV|ASIDE|UL|OL)$/.test(sibling.tagName)) break;
    if (sibling.closest(EXCLUDE_SELECTOR)) break;

    const text = collapseWhitespace(sibling.innerText);
    if (text.length >= 20) {
      // Take the last 2 sentences, capped at 250 chars — enough for pronoun resolution.
      const sentences = text.split(/(?<=[.!?])\s+/);
      return sentences.slice(-2).join(" ").slice(-250).trim();
    }
    sibling = sibling.previousElementSibling;
  }
  return "";
}

function getSectionHint(container) {
  if (!(container instanceof Element)) return "";

  // Prefer the closest previous heading in document flow.
  let node = container;
  while (node && node !== document.body) {
    let sibling = node.previousElementSibling;
    while (sibling) {
      if (/^H[1-6]$/.test(sibling.tagName)) {
        return normalizeHeadingText(sibling.textContent);
      }
      const nestedHeading = sibling.querySelector?.("h1, h2, h3, h4, h5, h6");
      if (nestedHeading) {
        return normalizeHeadingText(nestedHeading.textContent);
      }
      sibling = sibling.previousElementSibling;
    }
    node = node.parentElement;
  }

  const closestHeading = container.closest("section, article, main, [id='mw-content-text']")?.querySelector(
    "h1, h2, h3, h4, h5, h6"
  );
  if (closestHeading) {
    return normalizeHeadingText(closestHeading.textContent);
  }

  return "";
}

/** The check running for each post, so the same text is not sent twice at once. */
const checksInFlight = new WeakMap();
let recheckTimer = null;
let recheckAttempts = 0;
/** Goes up when the OpenAI key changes, so checks running with the old one do not count. */
let openAiKeyVersion = 0;
/** Asking again would fail the same way: these need a new key, or OpenAI refused this post. */
const NO_TIMED_RETRY = ["no-key", "bad-key", "rejected"];

function recheckFailedContainers() {
  clearTimeout(recheckTimer);
  recheckTimer = null;
  if (observersStopped) return;
  document.querySelectorAll(`[${CHECK_FAILED_ATTR}]`).forEach((el) => {
    el.removeAttribute(CHECK_FAILED_ATTR);
    el.removeAttribute(PROCESSED_ATTR);
  });
  debounceProcessVisible();
}

function scheduleRecheck() {
  if (recheckTimer != null) return;
  const delay = RECHECK_DELAYS_MS[Math.min(recheckAttempts, RECHECK_DELAYS_MS.length - 1)];
  recheckAttempts += 1;
  recheckTimer = setTimeout(recheckFailedContainers, delay);
}

/** A blur on YouTube or on a Reddit comment can stay on during a recheck, until there is a new answer. */
function removeKeptBlur(container) {
  const canBeKept = isYouTubeHost() || (isRedditHost() && isRedditCommentContainer(container));
  if (canBeKept && getPlotArmorBlurSurface(container).classList.contains(BLUR_CLASS)) {
    revealContainer(container, { skipReport: true });
  }
}

async function evaluateContainer(container) {
  if (!(container instanceof Element)) return;
  const logical = resolvePlotArmorContainer(container);
  if (logical.getAttribute(PROCESSED_ATTR) === "1") return;
  if (isYouTubeHost()) {
    youtubeCheckedContent.set(logical, getYouTubeContent(logical));
    // Checked without the title, or with another one: compare everything when the title next changes.
    const isAboutVideo = logical.matches(`${YOUTUBE_COMMENT_SELECTOR}, ${YOUTUBE_WATCH_DESCRIPTION_SELECTOR}`);
    if (isAboutVideo && getYouTubeWatchTitle(logical) !== lastWatchTitle) lastWatchTitle = "";
  }
  if (wasPlotArmorUserRevealed(logical)) {
    removeKeptBlur(logical);
    logical.setAttribute(PROCESSED_ATTR, "1");
    return;
  }

  const evalGeneration = evaluationGeneration.get(logical) || 0;
  const evalShieldListVersion = shieldListVersion;
  const isStale = () =>
    evalShieldListVersion !== shieldListVersion || isStaleEvaluation(logical, evalGeneration);

  const textToAnalyze = extractContainerText(logical);
  const isRedditComment = isRedditHost() && isRedditCommentContainer(logical);
  const isYouTubeComment = isYouTubeHost() && logical.matches(YOUTUBE_COMMENT_SELECTOR);
  let minLengthForContainer = isRedditComment || isYouTubeComment ? 20 : MIN_TEXT_LENGTH;
  // Video titles are short: "Ned Stark dies" is enough to spoil.
  if (isYouTubeHost() && !isYouTubeComment) minLengthForContainer = 8;

  if (!textToAnalyze || textToAnalyze.length < minLengthForContainer) {
    // X hydrates tweet copy after mount; a first paint under MIN_TEXT_LENGTH used to mark
    // processed and skip blur forever. Retry a few times before giving up (TC#X-hydrate).
    if (isXHost()) {
      const attempts = Number(logical.dataset.paTextHydrationAttempts || "0");
      const allowRetry =
        !textToAnalyze ||
        (textToAnalyze.length >= 5 && textToAnalyze.length < MIN_TEXT_LENGTH);
      if (attempts < 3 && allowRetry) {
        logical.dataset.paTextHydrationAttempts = String(attempts + 1);
        const delay = textToAnalyze ? 320 + attempts * 500 : 180 + attempts * 280;
        setTimeout(() => {
          if (observersStopped || !logical.isConnected) return;
          if (logical.getAttribute(PROCESSED_ATTR) === "1") return;
          if (wasPlotArmorUserRevealed(logical)) return;
          void evaluateContainer(logical);
        }, delay);
        return;
      }
    }
    removeKeptBlur(logical);
    logical.setAttribute(PROCESSED_ATTR, "1");
    return;
  }
  delete logical.dataset.paTextHydrationAttempts;

  const analysisText = textToAnalyze.slice(0, MAX_ANALYZE_CHARS);
  const threadTitle = isRedditComment ? getRedditThreadTitle() : "";
  if (isRedditComment) {
    checkedThreadTitle.set(logical, threadTitle);
    // Checked without the title, or with another one: compare every comment when it next appears.
    if (threadTitle !== lastThreadTitle) lastThreadTitle = "";
  }
  // The heading nearest to a Reddit comment is the thread's title, not a section like "Reviews".
  const sectionHint = isXHost() || isYouTubeHost() || isRedditComment ? "" : getSectionHint(logical);
  const precedingContext = getPrecedingContext(logical);
  const evalKeyVersion = openAiKeyVersion;
  const checkKey = `${evalKeyVersion}:${evalShieldListVersion}:${evalGeneration}:${threadTitle}:${precedingContext}:${analysisText}`;
  if (checksInFlight.get(logical) === checkKey) return;
  checksInFlight.set(logical, checkKey);
  let checkFailed = false;
  let verdict = null;
  debugLog("Evaluating container", { textLength: textToAnalyze.length, tag: logical.tagName, hasPrecedingContext: Boolean(precedingContext) });

  try {
    const response = await sendExtensionMessage({
      type: "SEMANTIC_CHECK",
      textToAnalyze: analysisText,
      precedingContext,
      threadTitle,
      sectionHint,
      containerTag: logical.tagName,
    });
    if (response == null) {
      debugLog("SEMANTIC_CHECK skipped: extension runtime unavailable");
    } else {
      debugLog("Semantic check response", response?.data || response);
      verdict = response.data;
      checkFailed = !response.ok || Boolean(verdict?.checkFailed);
    }

    if (!isStale() && verdict) lastVerdicts.set(logical, verdict);
    if (!isStale() && verdict && !checkFailed) removeKeptBlur(logical);

    if (isStale()) {
      debugLog("skip blur: stale evaluation after reveal or shield list change");
    } else if (response?.ok && response.data?.isSpoiler) {
      if (wasPlotArmorUserRevealed(logical)) {
        debugLog("skip blur after reveal: in-flight check resolved late");
      } else {
        blurContainer(logical, {
          matchedShow: response.data?.matchedShow || "",
          reason: response.data?.reason || "",
          confidence: response.data?.confidence ?? null,
          source: response.data?.source || "",
        });
        debugLog("Container blurred", { reason: response.data?.reason });
      }
    }
  } catch (error) {
    checkFailed = true;
    if (isContextInvalidated(error)) {
      shutdownObservers();
    } else if (MESSAGE_CHANNEL_CLOSED_RE.test(String(error?.message || error))) {
      debugLog("SEMANTIC_CHECK failed: background did not respond in time (service worker may have slept)");
    } else {
      console.error("Plot Armor semantic request failed", error);
    }
  } finally {
    // A newer check of this post (changed text or key) has the last word.
    const isLatest = checksInFlight.get(logical) === checkKey;
    if (isLatest) checksInFlight.delete(logical);
    if (checkFailed && evalKeyVersion !== openAiKeyVersion) {
      debounceProcessVisible();
    } else if (isLatest && !isStale()) {
      logical.setAttribute(PROCESSED_ATTR, "1");
      if (checkFailed) {
        logical.setAttribute(CHECK_FAILED_ATTR, "1");
        if (!NO_TIMED_RETRY.includes(verdict?.issue)) scheduleRecheck();
      } else {
        logical.removeAttribute(CHECK_FAILED_ATTR);
        // Most posts never reach the AI, so only an answer from it shows that it is back.
        if (verdict?.source === "semantic-fused") recheckAttempts = 0;
      }
    }
  }
}

function pumpEvaluationQueue() {
  while (activeEvaluations < EVAL_CONCURRENCY_LIMIT && pendingEvaluationQueue.length) {
    const next = pendingEvaluationQueue.shift();
    queuedContainers.delete(next);
    if (!next || !next.isConnected) continue;
    const logical = resolvePlotArmorContainer(next);
    if (logical.getAttribute(PROCESSED_ATTR) === "1") continue;
    if (wasPlotArmorUserRevealed(logical)) {
      removeKeptBlur(logical);
      continue;
    }

    activeEvaluations += 1;
    void evaluateContainer(next).finally(() => {
      activeEvaluations -= 1;
      pumpEvaluationQueue();
    });
  }
}

function enqueueEvaluation(container, priority = false) {
  if (!(container instanceof Element)) return;
  const logical = resolvePlotArmorContainer(container);
  if (logical.getAttribute(PROCESSED_ATTR) === "1") return;
  if (wasPlotArmorUserRevealed(logical)) {
    removeKeptBlur(logical);
    return;
  }
  if (queuedContainers.has(container)) {
    // Already queued — if now high priority, move to front.
    if (priority) {
      const idx = pendingEvaluationQueue.indexOf(container);
      if (idx > 0) {
        pendingEvaluationQueue.splice(idx, 1);
        pendingEvaluationQueue.unshift(container);
      }
    }
    return;
  }
  queuedContainers.add(container);
  if (priority) {
    pendingEvaluationQueue.unshift(container);
  } else {
    pendingEvaluationQueue.push(container);
  }
  pumpEvaluationQueue();
}

function processVisibleContainers() {
  visibleContainers.forEach((container) => {
    if (container.getAttribute(VISIBLE_ATTR) === "1") {
      enqueueEvaluation(container, true);
    }
  });
}

function debounceProcessVisible() {
  if (processVisibleDebounce) clearTimeout(processVisibleDebounce);
  processVisibleDebounce = setTimeout(processVisibleContainers, DEBOUNCE_MS);
}

const intersectionObserver = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      const container = entry.target;
      if (entry.isIntersecting) {
        container.setAttribute(VISIBLE_ATTR, "1");
        visibleContainers.add(container);
        // Enqueue immediately with priority so content the user can actually
        // see is processed before off-screen paragraphs already in the queue.
        enqueueEvaluation(container, true);
        // Back on screen, maybe under another title than the one it was checked with.
        if (youtubeCheckedContent.has(container)) queueYouTubeRefresh(container);
      } else {
        container.setAttribute(VISIBLE_ATTR, "0");
        visibleContainers.delete(container);
      }
    });
  },
  { root: null, rootMargin: `${PREFETCH_MARGIN_PX}px 0px`, threshold: 0.01 }
);

function observeContainer(container) {
  if (!(container instanceof Element)) return;
  if (shouldSkipContainer(container)) {
    cleanupObservedContainer(container);
    return;
  }
  if (observedContainers.has(container)) return;
  observedContainers.add(container);
  intersectionObserver.observe(container);
  // The description and comments may have been checked before their title was there.
  if (isYouTubeHost() && container.matches(YOUTUBE_WATCH_TITLE_SELECTOR)) queueYouTubeRefresh(container);
  // Eagerly queue near-viewport nodes so blur decisions can land before users
  // visually scan the line/card.
  const rect = container.getBoundingClientRect();
  const viewHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
  if (viewHeight > 0) {
    const nearViewport = rect.bottom >= -PREFETCH_MARGIN_PX && rect.top <= viewHeight + PREFETCH_MARGIN_PX;
    // A page YouTube keeps hidden measures 0 by 0 at the top left. The observer queues it once it is shown.
    const isHidden = isYouTubeHost() && !rect.width && !rect.height;
    if (nearViewport && !isHidden) enqueueEvaluation(container, true);
  }
}

function shouldSkipContainer(container) {
  if (!(container instanceof Element)) return true;
  // The YouTube list already names exact elements.
  if (isYouTubeHost()) return resolvePlotArmorContainer(container) !== container;
  if (container.closest(EXCLUDE_SELECTOR)) return true;

  const className = (container.className || "").toString().toLowerCase();
  const id = (container.id || "").toLowerCase();
  if (
    className.includes("toclevel") ||
    className.includes("toc") ||
    className.includes("navbox") ||
    className.includes("infobox") ||
    className.includes("reference") ||
    id.includes("toc")
  ) {
    return true;
  }

  if (isRedditHost()) {
    // Feed layout: <article data-post-id> wraps <shreddit-post>. Only observe the post.
    if (container.matches("article") && container.querySelector("shreddit-post")) {
      return true;
    }
    // Avoid double-blur / double-reveal: shreddit wraps a card in <shreddit-post>
    // (or legacy article[data-testid=post-container]) and also exposes inner
    // <article> / div[data-click-id=body] that match the same candidate list.
    // We only want the outer post root observed; inner shells share the same text.
    const insidePostRoot = ["shreddit-post", 'article[data-testid="post-container"]'].some((rootSelector) => {
      const postRoot = container.closest(rootSelector);
      return postRoot && postRoot !== container;
    });
    if (
      insidePostRoot &&
      !isRedditCommentContainer(container) &&
      container.matches('article, div[data-click-id="body"]')
    ) {
      return true;
    }

    const ownText = extractContainerText(container);
    if (!ownText || ownText.length < 5) return true;
  }

  return false;
}

function discoverContainers(root = document) {
  if (!shouldActivatePlotArmor()) return;
  if (!(root instanceof Element || root instanceof Document)) return;
  const candidateSelector = getCandidateSelector();

  if (root instanceof Element && root.matches(candidateSelector)) {
    observeContainer(root);
  }
  root.querySelectorAll(candidateSelector).forEach(observeContainer);
}

function isContextInvalidated(error) {
  return (
    error instanceof Error &&
    (error.message.includes("Extension context invalidated") ||
      error.message.includes("Could not establish connection"))
  );
}

/** Nothing on the page is read until the background worker says this site is on. */
let observersStopped = true;
function shutdownObservers() {
  if (observersStopped) return;
  observersStopped = true;
  clearTimeout(recheckTimer);
  recheckTimer = null;
  clearMissedSpoilerButton();
  reportButtons.clear();
  mutationObserver.disconnect();
  intersectionObserver.disconnect();
  pendingEvaluationQueue.length = 0;
  debugLog("Extension context lost — observers shut down. Reload the page to re-activate Plot Armor.");
}

const changedYouTubeContainers = new Set();
let youtubeRefreshTimer = null;
/** The video title that the description and comments were last compared with. */
let lastWatchTitle = "";

function queueYouTubeRefresh(container) {
  changedYouTubeContainers.add(container);
  if (youtubeRefreshTimer == null) youtubeRefreshTimer = setTimeout(refreshChangedYouTubeContainers, DEBOUNCE_MS);
}

/** YouTube fills existing nodes with new videos and comments, so a finished check can go out of date. */
function refreshChangedYouTubeContainers() {
  youtubeRefreshTimer = null;
  const changed = Array.from(changedYouTubeContainers);
  changedYouTubeContainers.clear();
  if (observersStopped) return;
  // Comments and the description are checked together with the video's title.
  const watchTitle = changed
    .filter((container) => container.matches(YOUTUBE_WATCH_TITLE_SELECTOR))
    .map(getYouTubeWatchTitle)
    .find(Boolean);
  if (watchTitle && watchTitle !== lastWatchTitle) {
    lastWatchTitle = watchTitle;
    changed.push(...document.querySelectorAll(`${YOUTUBE_COMMENT_SELECTOR}, ${YOUTUBE_WATCH_DESCRIPTION_SELECTOR}`));
  }
  changed.forEach((container) => {
    if (!container.isConnected || !observedContainers.has(container)) return;
    const content = getYouTubeContent(container);
    const checkedContent = youtubeCheckedContent.get(container);
    if (checkedContent === content) return;
    youtubeCheckedContent.set(container, content);
    invalidateContainerEvaluations(container);
    // Same words under a new title: keep a blur until the new check answers, so nothing flashes.
    const isSameText = checkedContent?.split("\n").pop() === content.split("\n").pop();
    if (!isSameText || wasPlotArmorUserRevealed(container)) revealContainer(container, { skipReport: true });
    if (missedReport.container === container) clearMissedSpoilerButton();
    lastVerdicts.delete(container);
    container.removeAttribute(PROCESSED_ATTR);
    container.removeAttribute(CHECK_FAILED_ATTR);
    // Not seen yet, as in a background tab: the observer queues it once it comes near the screen.
    if (container.getAttribute(VISIBLE_ATTR) === "1") enqueueEvaluation(container, true);
  });
}

function noteYouTubeChange(node) {
  const element = node instanceof Element ? node : node.parentElement;
  if (!element?.closest(getCandidateSelector())) return;
  queueYouTubeRefresh(resolvePlotArmorContainer(element));
}

/** The thread title each Reddit comment was last checked with. */
const checkedThreadTitle = new WeakMap();
let lastThreadTitle = "";

/** Comments can load before their thread's title, and Reddit changes threads without a new page. */
function recheckCommentsUnderNewTitle() {
  const title = getRedditThreadTitle();
  if (!title || title === lastThreadTitle) return;
  lastThreadTitle = title;
  document.querySelectorAll(REDDIT_COMMENT_SELECTOR).forEach((comment) => {
    const container = resolvePlotArmorContainer(comment);
    if (!checkedThreadTitle.has(container) || checkedThreadTitle.get(container) === title) return;
    if (wasPlotArmorUserRevealed(container)) return;
    // A blur stays until the new check answers, so nothing flashes.
    invalidateContainerEvaluations(container);
    container.removeAttribute(PROCESSED_ATTR);
    container.removeAttribute(CHECK_FAILED_ATTR);
    // Off screen, the observer queues it once it comes near again.
    if (container.getAttribute(VISIBLE_ATTR) !== "0") enqueueEvaluation(container, true);
  });
}

const mutationObserver = new MutationObserver((mutations) => {
  if (observersStopped) return;
  if (isRedditHost()) recheckCommentsUnderNewTitle();
  // The player alone changes the same few nodes many times a second.
  if (isYouTubeHost()) new Set(mutations.map((mutation) => mutation.target)).forEach(noteYouTubeChange);
  mutations.forEach((mutation) => {
    mutation.removedNodes.forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        cleanupRemovedSubtree(node);
      }
    });
    mutation.addedNodes.forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) {
        discoverContainers(node);
      }
    });
  });
});

/** Posts the user already revealed stay revealed: they have read them. */
function resetAndReevaluate() {
  shieldListVersion += 1;
  clearMissedSpoilerButton();
  document.querySelectorAll(`[${PROCESSED_ATTR}]`).forEach((el) => {
    el.removeAttribute(PROCESSED_ATTR);
    el.removeAttribute(CHECK_FAILED_ATTR);
  });
  document.querySelectorAll(`.${BLUR_CLASS}`).forEach((el) => {
    revealContainer(resolvePlotArmorContainer(el), { skipReport: true });
  });
  pendingEvaluationQueue.splice(0).forEach((container) => queuedContainers.delete(container));
  debounceProcessVisible();
}

// --- Turning a site on or off in settings ---

/** Reddit, X and YouTube each have a switch. On any other site this script only runs if the user allowed it. */
function getSiteId() {
  if (isRedditHost()) return "reddit";
  if (isXHost()) return "x";
  if (isYouTubeHost()) return "youtube";
  return "other";
}

function applySitesOff(sitesOff) {
  if (sitesOff.includes(getSiteId())) turnSiteOff();
  else turnSiteOn();
}

/** Goes up with every change and question, so a slow answer cannot undo a newer one. */
let siteSettingVersion = 0;

async function askWhichSitesAreOff() {
  const version = ++siteSettingVersion;
  const response = await sendExtensionMessage({ type: "GET_SITES_OFF" });
  if (response?.ok && version === siteSettingVersion) applySitesOff(response.data);
}

/** Uncovers everything and stops reading the page. */
function turnSiteOff() {
  if (observersStopped) return;
  resetAndReevaluate();
  clearTimeout(processVisibleDebounce);
  reportButtons.forEach((_, button) => button.remove());
  shutdownObservers();
  document.querySelectorAll(`[${VISIBLE_ATTR}]`).forEach((el) => el.removeAttribute(VISIBLE_ATTR));
  visibleContainers.clear();
  observedContainers = new WeakSet();
  checkPageIsReadable();
}

function turnSiteOn() {
  if (!observersStopped) return;
  observersStopped = false;
  if (plotArmorBooted) scanPage();
  else bootPlotArmor();
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "session" || !changes.sitesOff?.newValue) return;
  siteSettingVersion += 1;
  applySitesOff(changes.sitesOff.newValue);
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (observersStopped) return;
  // Saved data is closed to pages, so the background worker sends these signals instead.
  // The key changed, or the AI is answering again.
  const keyChanged = areaName === "session" && Boolean(changes.keyChangedSignal);
  const issueCleared = areaName === "session" && Boolean(changes.issueClearedSignal);
  if (keyChanged) openAiKeyVersion += 1;
  if (keyChanged || issueCleared) {
    recheckAttempts = 0;
    recheckFailedContainers();
  }
  if (areaName !== "session" || !changes.shieldsChangedSignal) return;
  debugLog("Storage changed, resetting reevaluation", { areaName });
  resetAndReevaluate();
});

// SPA URL change rescan (TC#3). X / Reddit navigate without a full reload
// (clicking a tweet, hitting back, switching Search tabs). Patch history methods
// + listen popstate, then rediscover containers and process visible ones.
function setupSpaNavigationListener() {
  let lastHref = location.href;
  const onUrlChange = () => {
    if (observersStopped) return;
    if (location.href === lastHref) return;
    lastHref = location.href;
    checkPageIsReadable();
    debugLog("SPA navigation detected, rediscovering", { href: lastHref });
    // New view -> let the host paint its tree, then rediscover.
    setTimeout(() => {
      if (observersStopped) return;
      if (isRedditHost()) recheckCommentsUnderNewTitle();
      discoverContainers(document);
      debounceProcessVisible();
    }, 50);
  };

  const wrap = (method) => {
    const orig = history[method];
    if (typeof orig !== "function" || orig.__plotArmorWrapped) return;
    const wrapped = function (...args) {
      const result = orig.apply(this, args);
      try {
        onUrlChange();
      } catch (_) {
        /* never break the host's navigation */
      }
      return result;
    };
    wrapped.__plotArmorWrapped = true;
    history[method] = wrapped;
  };
  wrap("pushState");
  wrap("replaceState");
  window.addEventListener("popstate", onUrlChange);
  window.addEventListener("hashchange", onUrlChange);
}

// --- Noticing that a site changed its layout, so no post is found and nothing gets hidden ---

const BLIND_CHECK_MS = 5000;
/** Checks in a row that must fail before saying so, because posts can take a while to load. */
const BLIND_CHECKS_NEEDED = 3;
const MIN_POST_LINKS = 5;
let failedBlindChecks = 0;
let blindCheckHref = "";
let isPageUnreadable = false;

/** Pages that show a list of posts, and what a link to a post looks like there. Addresses survive a redesign. */
function getPostLinkPattern() {
  const path = location.pathname;
  if (isXHost()) {
    // The Media and People tabs of a search have no normal posts.
    const isPostSearch = path === "/search" && !/[?&]f=(media|image|video|user|list)\b/.test(location.search);
    return path === "/home" || isPostSearch || /^\/[^/]+\/status\/\d+\/?$/.test(path) ? /\/status\/(\d+)/ : null;
  }
  if (isRedditHost()) {
    const isFeed = /^\/(r\/[^/]+\/?)?((best|hot|new|top|rising)\/?)?$/.test(path);
    return isFeed || /\/comments\//.test(path) ? /\/comments\/(\w+)/ : null;
  }
  if (isYouTubeHost()) return ["/", "/watch", "/results"].includes(path) ? /\/watch\?v=([\w-]+)/ : null;
  return null;
}

/** True when the page links to several posts but not one is found. */
function hasUnreadablePosts() {
  const pattern = getPostLinkPattern();
  if (!pattern) return false;
  for (const post of document.querySelectorAll(getCandidateSelector())) {
    if (extractContainerText(post).length >= 8) return false;
  }
  const ids = new Set();
  for (const link of document.querySelectorAll("a[href]")) {
    const id = link.getAttribute("href").match(pattern)?.[1];
    // Sidebars list posts from elsewhere, also when the page itself has none.
    if (id && !link.closest("aside, nav, [role='complementary'], [id*='sidebar' i], recent-posts")) ids.add(id);
    if (ids.size >= MIN_POST_LINKS) return true;
  }
  return false;
}

function checkPageIsReadable() {
  if (document.hidden && !observersStopped) return;
  if (blindCheckHref !== location.href) failedBlindChecks = 0;
  blindCheckHref = location.href;
  failedBlindChecks = !observersStopped && hasUnreadablePosts() ? failedBlindChecks + 1 : 0;
  const isUnreadable = failedBlindChecks >= BLIND_CHECKS_NEEDED;
  if (isUnreadable === isPageUnreadable) return;
  isPageUnreadable = isUnreadable;
  void sendExtensionMessage({ type: "PAGE_UNREADABLE", isUnreadable }).catch(() => {});
}

// X often virtualizes the search column; scroll can mount new `article` nodes without
// a mutation that bubbles the way we expect. Debounced rescan keeps the queue warm (TC#4).
function setupXScrollRediscover() {
  if (!isXHost()) return;
  let scrollTimer = null;
  window.addEventListener(
    "scroll",
    () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => {
        if (observersStopped) return;
        discoverContainers(document);
        debounceProcessVisible();
      }, 350);
    },
    { passive: true, capture: true }
  );
}

let plotArmorBooted = false;

function scanPage() {
  discoverContainers(document);
  mutationObserver.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    characterData: isYouTubeHost(),
    ...(isRedditHost() ? { attributeFilter: ["post-title"] } : {}),
  });
}

function bootPlotArmor() {
  if (plotArmorBooted || observersStopped) return;
  if (!shouldActivatePlotArmor()) return;
  if (!document.documentElement) return;
  if (/^image\//i.test(document.contentType || "")) return;

  injectStyles();

  const run = () => {
    if (plotArmorBooted || observersStopped) return;
    if (!document.body && !document.documentElement) return;
    plotArmorBooted = true;
    installRedditEarlyRevealGuard();
    scanPage();
    setupMissedSpoilerButton();
    setupSpaNavigationListener();
    setupXScrollRediscover();
    setupXResize();
    setInterval(checkPageIsReadable, BLIND_CHECK_MS);
    debugLog("Semantic scanner initialized");
  };

  if (!document.body && document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run, { once: true });
  } else {
    run();
  }
}

// The popup asks when it opens.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "GET_PAGE_STATUS") sendResponse({ isUnreadable: isPageUnreadable && !observersStopped });
});

const reportAskFailure = (error) => console.error("Plot Armor could not check whether this site is on", error);
askWhichSitesAreOff().catch(reportAskFailure);
// A page kept for the Back button misses changes made meanwhile.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  // Chrome dropped this tab's badge when the page was left, so it has to be asked for again.
  isPageUnreadable = false;
  failedBlindChecks = 0;
  askWhichSitesAreOff().catch(reportAskFailure);
});
