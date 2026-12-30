// Small helpers that every background file uses.

const LOG_PREFIX = "[Plot Armor background]";
const DEBUG = false;

function debugLog(message, payload) {
  if (!DEBUG) return;
  if (payload !== undefined) console.info(message, payload);
  else console.info(message);
}

function normalizeList(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const output = [];

  values.forEach((value) => {
    const normalized = String(value || "").trim().replace(/\s+/g, " ");
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    output.push(normalized);
  });

  return output;
}

function stripToJsonObject(rawText) {
  const cleaned = String(rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    return cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

function normalizeUnknownError(error) {
  if (error instanceof Error) {
    return {
      message: error.message || "Unknown error",
      stack: error.stack || "",
      name: error.name || "Error",
    };
  }
  if (typeof error === "string") {
    return { message: error, stack: "", name: "NonErrorString" };
  }
  if (error && typeof error === "object") {
    const maybeMessage =
      typeof error.message === "string" && error.message.trim()
        ? error.message.trim()
        : "";
    let serialized = "";
    try {
      serialized = JSON.stringify(error);
    } catch (_) {
      serialized = String(error);
    }
    return {
      message: maybeMessage || serialized || "Unknown non-Error object",
      stack: typeof error.stack === "string" ? error.stack : "",
      name: typeof error.name === "string" ? error.name : "NonErrorObject",
      details: error,
    };
  }
  return { message: String(error), stack: "", name: typeof error };
}

function hashText(inputText) {
  let hash = 5381;
  const input = String(inputText || "");
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 33) ^ input.charCodeAt(i);
  }
  return (hash >>> 0).toString(16);
}

function normalizeForMatch(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Strip streaming/studio prefixes that never appear in Wikipedia titles.
// e.g. "Marvel's Daredevil" → "Daredevil", "Netflix's Narcos" → "Narcos"
function wikiShortName(showName) {
  return showName
    .replace(/['']/g, "'")
    .replace(/^(?:Marvel(?:'s)?|DC(?:'s)?|Netflix(?:'s)?|Amazon(?:'s)?|Hulu(?:'s)?|Apple(?:'s)?|Disney(?:\+|'s)?)\s+/i, "")
    .trim();
}
