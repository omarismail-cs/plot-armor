/* eslint-disable no-console */
/**
 * Plot Armor fixture runner for the command line (no browser needed).
 *
 *   node tests/run-fixtures-cli.js                 offline: deterministic tiers only, no OpenAI quota
 *   node tests/run-fixtures-cli.js --live          also run the semantic judge against OpenAI
 *   node tests/run-fixtures-cli.js --ids PA-001,PA-045
 *   node tests/run-fixtures-cli.js --verbose       list every case, not just failures
 *
 * Offline, cases that need the semantic judge are reported as "needs LLM" and not scored.
 * --live reads OPENAI_API_KEY from the environment, falling back to the repo's .env file.
 *
 * Loads background.js into a sandbox with a stubbed `chrome` API and in-memory storage,
 * so nothing touches your real extension state. Stored story graphs are empty, the same
 * as the in-browser runner on a fresh profile, unless a fixture supplies its own
 * `showContexts` (show name -> story graph) to exercise graph-dependent rules.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const live = args.includes("--live");
const verbose = args.includes("--verbose");
const idsArg = args.includes("--ids") ? args[args.indexOf("--ids") + 1] : "";
const ids = String(idsArg || "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);

function readEnvFile() {
  try {
    return fs.readFileSync(path.join(ROOT, ".env"), "utf8");
  } catch (_) {
    return null;
  }
}

function memoryStorageArea(store) {
  return {
    async get(keys) {
      const out = {};
      [].concat(keys).forEach((key) => {
        if (key in store) out[key] = structuredClone(store[key]);
      });
      return out;
    },
    async setAccessLevel() {},
    async set(values) {
      Object.assign(store, structuredClone(values));
    },
  };
}

function loadBackground() {
  const local = {};
  if (live && process.env.OPENAI_API_KEY) local.OPENAI_API_KEY = process.env.OPENAI_API_KEY;

  const sandboxFetch = async (url, init) => {
    const target = String(url);
    if (target.endsWith("/.env")) {
      const envText = live ? readEnvFile() : null;
      return { ok: envText != null, status: envText != null ? 200 : 404, text: async () => envText || "" };
    }
    if (!live) throw new Error("offline fixture run: network disabled");
    return fetch(url, init);
  };

  const sandbox = {
    console: { ...console, warn: () => {}, error: verbose ? console.error : () => {} },
    fetch: sandboxFetch,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    crypto,
    URL,
    URLSearchParams,
    AbortSignal,
    chrome: {
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
      storage: {
        local: memoryStorageArea(local),
        sync: memoryStorageArea({}),
        session: memoryStorageArea({}),
        onChanged: { addListener() {} },
      },
      permissions: { contains: async () => false, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
      scripting: { getRegisteredContentScripts: async () => [] },
      runtime: {
        getURL: (file) => `chrome-extension://plot-armor/${file}`,
        getPlatformInfo: async () => ({}),
        getManifest: () => JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")),
        onMessage: { addListener: () => {} },
        onStartup: { addListener: () => {} }, onInstalled: { addListener: () => {} },
      },
    },
  };
  vm.createContext(sandbox);
  const runFile = (file) => vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
  sandbox.importScripts = (...files) => files.forEach(runFile);
  runFile("background.js");
  vm.runInContext("globalThis.__plotArmor = { handleSemanticCheck, getMetricsSummary, DETECTOR_VERSION };", sandbox);
  return {
    ...sandbox.__plotArmor,
    setShowContexts(showContexts) {
      local.showContexts = showContexts || {};
    },
  };
}

async function main() {
  const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures.json"), "utf8"));
  const selected = ids.length ? fixtures.filter((f) => ids.includes(f.id)) : fixtures;
  if (!selected.length) {
    console.warn("No fixtures selected.");
    process.exit(1);
  }

  const background = loadBackground();
  const failures = [];
  const needsLlm = [];
  let passed = 0;

  for (const f of selected) {
    background.setShowContexts(f.showContexts);
    const verdict = await background.handleSemanticCheck(
      String(f.text || ""),
      String(f.pageUrl || ""),
      String(f.sectionHint || ""),
      String(f.containerTag || "FIXTURE"),
      String(f.precedingContext || ""),
      Array.isArray(f.protectedShows) ? f.protectedShows : [],
      String(f.threadTitle || "")
    );

    const row = {
      id: f.id,
      expected: Boolean(f.expectedSpoiler),
      got: Boolean(verdict.isSpoiler),
      source: verdict.source || "",
      reason: verdict.reason || "",
    };

    if (verdict.source === "semantic-unavailable") {
      needsLlm.push(row);
      if (verbose) console.log(`  skip  ${f.id}  needs LLM`);
      continue;
    }

    const expectedShow = f.expectedMatchedShow ? String(f.expectedMatchedShow) : null;
    const showOk = !expectedShow || verdict.matchedShow === expectedShow;
    if (row.got === row.expected && showOk) {
      passed += 1;
      if (verbose) console.log(`  pass  ${f.id}  ${row.source} (${row.reason})`);
    } else {
      failures.push({ ...row, expectedShow, gotShow: verdict.matchedShow || null });
      if (verbose) console.log(`  FAIL  ${f.id}  ${row.source} (${row.reason})`);
    }
  }

  const scored = passed + failures.length;
  console.log(
    `[Plot Armor fixtures] ${background.DETECTOR_VERSION} ${live ? "live" : "offline"}: ` +
      `${passed}/${scored} passed` +
      (needsLlm.length ? `, ${needsLlm.length} need the LLM (run with --live)` : "")
  );
  if (failures.length) console.table(failures);

  if (live) {
    const metrics = await background.getMetricsSummary();
    console.log(
      `[Plot Armor fixtures] local intercept ${metrics.localInterceptPct}%, LLM checks ${metrics.llmChecks}, LLM calls ${metrics.llmCalls}`
    );
  }

  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
