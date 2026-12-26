import { safeHttpUrl, type Blueprint } from "../schema/blueprint";

export const DEFAULT_PUBLIC_POOL_URL =
  "https://nav3057.github.io/morning-gazette/daily_pool.json";

export const PLACEHOLDER_KINDLE_EMAIL = "alex-gazette@kindle.com";

export interface KindleAppsScriptOptions {
  kindleEmail: string;
  deliveryHour: number;
  timezone: string;
  poolUrl?: string;
}

export interface StoredZipEntry {
  name: string;
  data: Uint8Array | string;
}

export interface KindleEmailValidation {
  valid: boolean;
  normalized: string;
  error?: string;
}

const KINDLE_EMAIL_RE =
  /^[a-z0-9][a-z0-9._%+-]{0,63}@(?:(?:free\.)?kindle\.com|kindle\.(?:co\.uk|co\.jp|de|fr|it|es|in|ca|cn|com\.au|com\.br|com\.mx))$/i;

const GENERIC_EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * Validate an Amazon Send-to-Kindle email address (@kindle.com, @free.kindle.com,
 * or regional Amazon Kindle domains).
 */
export function validateKindleEmail(raw: string): KindleEmailValidation {
  const normalized = String(raw || "").trim().toLowerCase();
  if (!normalized) {
    return {
      valid: false,
      normalized: "",
      error: "Enter your Send-to-Kindle address ending in @kindle.com.",
    };
  }
  if (/[\r\n\s<>]/.test(normalized) || normalized.length > 120) {
    return {
      valid: false,
      normalized,
      error: "Kindle email address contains invalid characters or is too long.",
    };
  }
  if (!KINDLE_EMAIL_RE.test(normalized)) {
    if (GENERIC_EMAIL_RE.test(normalized)) {
      return {
        valid: false,
        normalized,
        error:
          "Use your Amazon Send-to-Kindle address ending in @kindle.com (found in Amazon Content & Devices -> Preferences).",
      };
    }
    return {
      valid: false,
      normalized,
      error: "Enter a valid @kindle.com email address (for example, alex-gazette@kindle.com).",
    };
  }
  return { valid: true, normalized };
}

/**
 * Pure-JS UTF-8 encoder (works identically in Node, browsers, and Google Apps Script V8).
 * Safely replaces lone UTF-16 surrogates with U+FFFD so output is always valid UTF-8.
 */
export function utf8ToBytes(str: string): Uint8Array {
  const input = String(str ?? "");
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      if (i + 1 < input.length) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
          i += 1;
        } else {
          cp = 0xfffd;
        }
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

function crc32Bytes(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32LE(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = value & 0xff;
  buf[offset + 1] = (value >>> 8) & 0xff;
  buf[offset + 2] = (value >>> 16) & 0xff;
  buf[offset + 3] = (value >>> 24) & 0xff;
}

/**
 * Pure-JS PKZIP STORE (method 0, uncompressed) + IEEE CRC-32 builder.
 * Guarantees the first entry (mimetype) is stored uncompressed with zero extra fields
 * at byte offset 30, satisfying strict EPUB 3 OCF and Amazon Send-to-Kindle validators.
 */
export function buildStoredZipBytes(entries: StoredZipEntry[]): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = utf8ToBytes(entry.name);
    const dataBytes =
      entry.data instanceof Uint8Array ? entry.data : utf8ToBytes(String(entry.data));
    const isAsciiName = nameBytes.every((b) => b < 0x80);
    return {
      nameBytes,
      dataBytes,
      crc: crc32Bytes(dataBytes),
      flags: isAsciiName ? 0x0000 : 0x0800,
      localOffset: 0,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.localOffset = localTotal;
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    cdTotal += 46 + item.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  let pos = 0;

  // Local file headers + stored payloads
  for (const item of prepared) {
    writeU32LE(out, pos, 0x04034b50); // Local file header signature
    writeU16LE(out, pos + 4, 20); // Version needed: 2.0
    writeU16LE(out, pos + 6, item.flags);
    writeU16LE(out, pos + 8, 0); // Compression method 0 = STORE
    writeU16LE(out, pos + 10, 0x0000); // Mod time
    writeU16LE(out, pos + 12, 0x5421); // Mod date (2022-01-01)
    writeU32LE(out, pos + 14, item.crc);
    writeU32LE(out, pos + 18, item.dataBytes.length);
    writeU32LE(out, pos + 22, item.dataBytes.length);
    writeU16LE(out, pos + 26, item.nameBytes.length);
    writeU16LE(out, pos + 28, 0); // Extra field length = 0
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    out.set(item.dataBytes, pos);
    pos += item.dataBytes.length;
  }

  const cdStart = pos;

  // Central directory headers
  for (const item of prepared) {
    writeU32LE(out, pos, 0x02014b50); // Central directory signature
    writeU16LE(out, pos + 4, 20); // Version made by
    writeU16LE(out, pos + 6, 20); // Version needed
    writeU16LE(out, pos + 8, item.flags);
    writeU16LE(out, pos + 10, 0); // STORE
    writeU16LE(out, pos + 12, 0x0000);
    writeU16LE(out, pos + 14, 0x5421);
    writeU32LE(out, pos + 16, item.crc);
    writeU32LE(out, pos + 20, item.dataBytes.length);
    writeU32LE(out, pos + 24, item.dataBytes.length);
    writeU16LE(out, pos + 28, item.nameBytes.length);
    writeU16LE(out, pos + 30, 0); // Extra length
    writeU16LE(out, pos + 32, 0); // Comment length
    writeU16LE(out, pos + 34, 0); // Disk number start
    writeU16LE(out, pos + 36, 0); // Internal attrs
    writeU32LE(out, pos + 38, 0); // External attrs
    writeU32LE(out, pos + 42, item.localOffset);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // End of Central Directory (EOCD)
  writeU32LE(out, pos, 0x06054b50);
  writeU16LE(out, pos + 4, 0);
  writeU16LE(out, pos + 6, 0);
  writeU16LE(out, pos + 8, prepared.length);
  writeU16LE(out, pos + 10, prepared.length);
  writeU32LE(out, pos + 12, cdTotal);
  writeU32LE(out, pos + 16, cdStart);
  writeU16LE(out, pos + 20, 0);

  return out;
}

/**
 * Create a sanitized Blueprint copy suitable for cloud relay delivery or personal
 * Google Apps Script embedding. Preserves editorial preferences, sections, lenses,
 * cities, and outside_bubble locks while excluding any API keys or history.
 */
export function sanitizeBlueprintForKindle(blueprint: Blueprint): Blueprint {
  return {
    version: "1.0",
    profile: {
      name: (blueprint.profile.name || "Reader").trim().slice(0, 60) || "Reader",
      role: (blueprint.profile.role || "Builder & Lifelong Learner").trim().slice(0, 100),
      field: (blueprint.profile.field || "Technology & Science").trim().slice(0, 100),
      ...(blueprint.profile.education_level
        ? { education_level: blueprint.profile.education_level }
        : {}),
      ...(typeof blueprint.profile.research_depth === "number"
        ? { research_depth: Math.max(0, Math.min(100, Math.round(blueprint.profile.research_depth))) }
        : {}),
      ...(blueprint.profile.roots_country
        ? { roots_country: blueprint.profile.roots_country.trim().slice(0, 60) }
        : {}),
      ...(blueprint.profile.career_stage
        ? { career_stage: blueprint.profile.career_stage }
        : {}),
      watchlist: (blueprint.profile.watchlist || []).slice(0, 15),
      cities: (blueprint.profile.cities || []).slice(0, 5).map((c) => ({
        name: c.name,
        lat: c.lat,
        lon: c.lon,
        expires_at: c.expires_at ?? null,
        ...(c.role ? { role: c.role } : {}),
      })),
      growth_goals: (blueprint.profile.growth_goals || []).slice(0, 10),
      outside_bubble_locked: true,
    },
    sections: (blueprint.sections || []).slice(0, 12).map((s) => ({
      slug: s.slug,
      title: s.title,
      source_domains: Array.from(new Set(s.source_domains)).slice(0, 10),
      stories: Math.max(3, Math.min(18, Math.round(s.stories || 6))),
      ...(s.emphasis ? { emphasis: s.emphasis } : {}),
      include_podcasts: Boolean(s.include_podcasts),
      outside_bubble_slot: true,
      expires_at: s.expires_at ?? null,
    })),
    editorial: {
      tone: blueprint.editorial.tone,
      weekday_brief_words: blueprint.editorial.weekday_brief_words,
      weekend_brief_words: blueprint.editorial.weekend_brief_words,
      news_vs_growth_ratio: blueprint.editorial.news_vs_growth_ratio,
      boost_entities: (blueprint.editorial.boost_entities || []).slice(0, 25),
      mute_entities: (blueprint.editorial.mute_entities || []).slice(0, 25),
      mute_sources: (blueprint.editorial.mute_sources || []).slice(0, 25),
      ...(blueprint.editorial.politics_vs_business
        ? { politics_vs_business: blueprint.editorial.politics_vs_business }
        : {}),
      ...(blueprint.editorial.favorite_podcasts?.length
        ? { favorite_podcasts: blueprint.editorial.favorite_podcasts.slice(0, 15) }
        : {}),
      ...(blueprint.editorial.muted_podcasts?.length
        ? { muted_podcasts: blueprint.editorial.muted_podcasts.slice(0, 15) }
        : {}),
      ...(blueprint.editorial.tracked_voices?.length
        ? { tracked_voices: blueprint.editorial.tracked_voices.slice(0, 20) }
        : {}),
      ...(blueprint.editorial.ecosystem_lenses?.length
        ? {
            ecosystem_lenses: blueprint.editorial.ecosystem_lenses.slice(0, 6).map((lens) => ({
              id: lens.id,
              anchor: lens.anchor,
              domain: lens.domain,
              title: lens.title,
              focus: lens.focus,
              aspects: lens.aspects.slice(0, 6).map((a) => ({
                id: a.id,
                label: a.label,
                enabled: Boolean(a.enabled),
                keywords: (a.keywords || []).slice(0, 16),
                ...(a.boost_papers ? { boost_papers: true } : {}),
                ...(a.extra_domains?.length ? { extra_domains: a.extra_domains.slice(0, 4) } : {}),
              })),
            })),
          }
        : {}),
    },
    presentation: {
      theme: blueprint.presentation.theme,
      audio_style: blueprint.presentation.audio_style,
    },
  };
}

function safeJsonEmbed(value: unknown, pretty = false): string {
  const raw = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  return raw
    .replace(/<\//g, "<\\/")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Generate a complete, self-contained Google Apps Script (`Code.gs`) that runs
 * inside the user's own Google account at $0 forever with zero external backend
 * and zero API keys.
 */
export function generateKindleAppsScript(
  blueprint: Blueprint,
  options: KindleAppsScriptOptions
): string {
  const emailCheck = validateKindleEmail(options.kindleEmail);
  const effectiveEmail = emailCheck.valid ? emailCheck.normalized : PLACEHOLDER_KINDLE_EMAIL;
  const hour = Number.isFinite(options.deliveryHour)
    ? Math.max(0, Math.min(23, Math.floor(options.deliveryHour)))
    : 6;
  const tz = String(options.timezone || "America/Los_Angeles").trim() || "America/Los_Angeles";
  const poolUrl = safeHttpUrl(options.poolUrl) || DEFAULT_PUBLIC_POOL_URL;
  const cleanBlueprint = sanitizeBlueprintForKindle(blueprint);

  return `/**
 * The Morning Gazette — Personal Zero-Server Daily Kindle Delivery (Code.gs)
 * =========================================================================
 * Runs 100% inside your own Google account at $0 forever (no backend, no API keys).
 *
 * 3-STEP SETUP (~60 seconds):
 *   1. Open https://script.google.com -> New project -> paste this entire file into Code.gs -> Save.
 *   2. Make sure your own Gmail address is in Amazon's Approved Personal Document E-mail List:
 *      ${["https://www.amazon.com/hz/mycd/myx#", "home", "settings", "pdoc"].join("/")}
 *   3. Select "sendTodaysGazetteNow" from the toolbar and click Run (grant Gmail + URL fetch access).
 *      Once your Kindle receives the test edition, select "setupDailyTrigger" and click Run once!
 *
 * To pause or cancel daily delivery later, run "removeDailyTrigger".
 */

var KINDLE_EMAIL = ${safeJsonEmbed(effectiveEmail)};
var DELIVERY_HOUR = ${hour}; // 0-23 in TIMEZONE
var TIMEZONE = ${safeJsonEmbed(tz)};
var POOL_URL = ${safeJsonEmbed(poolUrl)};
var BLUEPRINT = ${safeJsonEmbed(cleanBlueprint, true)};

var XML_CTRL_RE_ = /[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\ufffe\\uffff]/g;
var WMO_MAP_ = {
  0: "Clear Skies",
  1: "Mainly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Foggy",
  48: "Rime Fog",
  51: "Light Drizzle",
  53: "Drizzle",
  61: "Light Rain",
  63: "Rain",
  65: "Heavy Rain",
  71: "Light Snow",
  80: "Showers",
  95: "Thunderstorm"
};

/**
 * Primary daily entrypoint — run manually to send immediately or via daily trigger.
 */
function sendTodaysGazetteNow() {
  var targetEmail = String(KINDLE_EMAIL || "").trim().toLowerCase();
  if (!targetEmail || targetEmail === ${safeJsonEmbed(PLACEHOLDER_KINDLE_EMAIL)}) {
    throw new Error("Update KINDLE_EMAIL at the top of Code.gs to your real @kindle.com address before sending.");
  }
  if (!/^[a-z0-9][a-z0-9._%+-]{0,63}@(?:(?:free\\.)?kindle\\.com|kindle\\.(?:co\\.uk|co\\.jp|de|fr|it|es|in|ca|cn|com\\.au|com\\.br|com\\.mx))$/i.test(targetEmail)) {
    throw new Error("KINDLE_EMAIL must be a valid Amazon Send-to-Kindle address ending in @kindle.com.");
  }

  var poolResp = UrlFetchApp.fetch(POOL_URL, { muteHttpExceptions: true, followRedirects: true });
  var statusCode = poolResp.getResponseCode();
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error("Could not fetch daily_pool.json (HTTP " + statusCode + ") from " + POOL_URL);
  }
  var pool;
  try {
    pool = JSON.parse(poolResp.getContentText("UTF-8"));
  } catch (parseErr) {
    throw new Error("Fetched daily_pool.json was not valid JSON: " + parseErr);
  }
  var weatherList = fetchWeatherForCities_(BLUEPRINT.profile && BLUEPRINT.profile.cities ? BLUEPRINT.profile.cities : []);
  var built = buildKindleEpubFromPool_(pool, weatherList);

  var signedBytes = toSignedGasBytes_(built.bytes);
  var epubBlob = Utilities.newBlob(signedBytes, "application/epub+zip", built.filename);
  // Use clean ASCII subject so SMTP/Amazon gateways never mangle non-ASCII headers
  var subject = "The Morning Gazette - " + built.edition.date_display;
  var body =
    "Your daily Morning Gazette (" +
    built.edition.date +
    ") is attached as a Kindle EPUB 3 edition.\\n" +
    "Sections: " +
    built.edition.sections.map(function (s) { return s.title + " (" + s.articles.length + ")"; }).join(", ") +
    "\\nDelivered directly from your own Google Apps Script.";

  MailApp.sendEmail({
    to: targetEmail,
    subject: subject,
    body: body,
    attachments: [epubBlob]
  });

  Logger.log("Sent " + built.filename + " (" + built.bytes.length + " bytes) to " + targetEmail);
}

/**
 * Run once to schedule automatic daily delivery at DELIVERY_HOUR in TIMEZONE.
 */
function setupDailyTrigger() {
  removeDailyTrigger();
  var hour = Math.max(0, Math.min(23, Math.floor(Number(DELIVERY_HOUR) || 6)));
  var builder = ScriptApp.newTrigger("sendTodaysGazetteNow")
    .timeBased()
    .everyDays(1)
    .atHour(hour);
  var appliedTz = TIMEZONE;
  try {
    if (TIMEZONE) {
      builder.inTimezone(TIMEZONE).create();
    } else {
      builder.create();
    }
  } catch (tzErr) {
    appliedTz = typeof Session !== "undefined" && Session.getScriptTimeZone ? Session.getScriptTimeZone() : "script-default";
    Logger.log("Timezone '" + TIMEZONE + "' rejected by Apps Script (" + tzErr + "); falling back to " + appliedTz);
    ScriptApp.newTrigger("sendTodaysGazetteNow")
      .timeBased()
      .everyDays(1)
      .atHour(hour)
      .create();
  }
  Logger.log("Scheduled daily Morning Gazette delivery at hour " + hour + " (" + appliedTz + ").");
}

/**
 * Run anytime to stop automatic daily delivery.
 */
function removeDailyTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  var removed = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "sendTodaysGazetteNow") {
      ScriptApp.deleteTrigger(triggers[i]);
      removed += 1;
    }
  }
  Logger.log("Removed " + removed + " Morning Gazette trigger(s).");
}

function fetchWeatherForCities_(cities) {
  var results = [];
  var todayStr = new Date().toISOString().slice(0, 10);
  var active = (cities || []).filter(function (c) {
    return c && (!c.expires_at || String(c.expires_at) >= todayStr);
  }).slice(0, 3);

  for (var i = 0; i < active.length; i++) {
    var c = active[i];
    if (typeof c.lat !== "number" || typeof c.lon !== "number" || !isFinite(c.lat) || !isFinite(c.lon)) continue;
    try {
      var url =
        "https://api.open-meteo.com/v1/forecast?latitude=" +
        encodeURIComponent(c.lat) +
        "&longitude=" +
        encodeURIComponent(c.lon) +
        "&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&temperature_unit=fahrenheit&timezone=auto&forecast_days=1";
      var resp = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (resp.getResponseCode() !== 200) continue;
      var data = JSON.parse(resp.getContentText("UTF-8"));
      var cur = data.current || {};
      var daily = data.daily || {};
      var code = Number(cur.weather_code || 0);
      results.push({
        location: c.name,
        unit_symbol: "F",
        current_temp: Math.round(Number(cur.temperature_2m != null ? cur.temperature_2m : 68)),
        high: Math.round(Number(daily.temperature_2m_max && daily.temperature_2m_max[0] != null ? daily.temperature_2m_max[0] : 72)),
        low: Math.round(Number(daily.temperature_2m_min && daily.temperature_2m_min[0] != null ? daily.temperature_2m_min[0] : 54)),
        condition: WMO_MAP_[code] || "Clear"
      });
    } catch (err) {
      Logger.log("Weather skipped for " + c.name + ": " + err);
    }
  }
  return results;
}

function toSignedGasBytes_(u8) {
  var out = new Array(u8.length);
  for (var i = 0; i < u8.length; i++) {
    out[i] = u8[i] > 127 ? u8[i] - 256 : u8[i];
  }
  return out;
}

function escapeRegExp_(s) {
  return String(s || "").replace(/[.*+?^\${}()|[\\]\\\\]/g, "\\\\$&");
}

function kwBoundedMatch_(haystack, keyword) {
  var kw = String(keyword || "").trim();
  if (!kw) return false;
  var re = new RegExp("\\\\b" + escapeRegExp_(kw) + "\\\\b", "i");
  return re.test(haystack);
}

function clipWords_(text, maxWords) {
  var words = String(text || "").trim().split(/\\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(" ");
  return words.slice(0, maxWords).join(" ").replace(/[,;:-]+$/, "") + "...";
}

function safeUrl_(raw) {
  var trimmed = String(raw || "").trim();
  if (!trimmed) return "";
  if (/^https?:\\/\\/[^\\s]+$/i.test(trimmed)) return trimmed;
  return "";
}

function stripLoneSurrogates_(str) {
  var input = String(str == null ? "" : str);
  var out = "";
  for (var i = 0; i < input.length; i++) {
    var c = input.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < input.length) {
        var next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += input.charAt(i) + input.charAt(i + 1);
          i += 1;
        }
      }
    } else if (c < 0xdc00 || c > 0xdfff) {
      out += input.charAt(i);
    }
  }
  return out;
}

function escXml_(val) {
  return stripLoneSurrogates_(val)
    .replace(XML_CTRL_RE_, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shortHash_(str) {
  var h = 2166136261;
  for (var i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (Math.imul ? Math.imul(h, 16777619) : ((h * 16777619) | 0)) >>> 0;
  }
  return h.toString(36);
}

function formatDateDisplay_(isoDate) {
  var parts = String(isoDate || "").split("-");
  if (parts.length !== 3) return String(isoDate || "Today");
  var d = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12, 0, 0));
  var days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  var months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  return days[d.getUTCDay()] + ", " + months[d.getUTCMonth()] + " " + d.getUTCDate() + ", " + d.getUTCFullYear();
}

function titleTokens_(title) {
  var raw = String(title || "").toLowerCase().replace(/[^a-z0-9\\s]/g, " ").split(/\\s+/);
  var out = {};
  for (var i = 0; i < raw.length; i++) {
    if (raw[i].length >= 4) out[raw[i]] = true;
  }
  return out;
}

function tokenOverlap_(a, b) {
  var aKeys = Object.keys(a);
  if (!aKeys.length) return 0;
  var hits = 0;
  for (var i = 0; i < aKeys.length; i++) {
    if (b[aKeys[i]]) hits += 1;
  }
  return hits / Math.max(1, Math.min(aKeys.length, Object.keys(b).length));
}

function isMutedItem_(item, muteSources, muteEntities) {
  var srcLow = String(item.source || "").toLowerCase();
  for (var i = 0; i < muteSources.length; i++) {
    if (muteSources[i] && srcLow.indexOf(muteSources[i]) !== -1) return true;
  }
  var hay = String(item.title || "") + " " + String(item.snippet || "");
  for (var j = 0; j < muteEntities.length; j++) {
    if (muteEntities[j] && kwBoundedMatch_(hay, muteEntities[j])) return true;
  }
  return false;
}

function compileEditionForKindle_(pool, blueprint, weatherList) {
  var bp = blueprint || BLUEPRINT;
  var todayStr = (pool && pool.date) || new Date().toISOString().slice(0, 10);
  var editorial = bp.editorial || {};
  var profile = bp.profile || {};
  var muteSources = (editorial.mute_sources || []).map(function (s) { return String(s).trim().toLowerCase(); }).filter(Boolean);
  var muteEntities = (editorial.mute_entities || []).map(function (s) { return String(s).trim(); }).filter(Boolean);
  var boostEntities = (editorial.boost_entities || []).map(function (s) { return String(s).trim(); }).filter(Boolean);
  var mutedPods = (editorial.muted_podcasts || []).map(function (s) { return String(s).trim().toLowerCase(); }).filter(Boolean);
  var favPods = (editorial.favorite_podcasts || []).map(function (s) { return String(s).trim().toLowerCase(); }).filter(Boolean);
  var lenses = editorial.ecosystem_lenses || [];
  var researchDepth = typeof profile.research_depth === "number" ? profile.research_depth : 40;

  var activeSections = (bp.sections || []).filter(function (s) {
    return !s.expires_at || String(s.expires_at) >= todayStr;
  });
  if (!activeSections.length) activeSections = (bp.sections || []).slice(0, 4);

  var empRank = function (e) { return e === "more" ? 0 : e === "less" ? 2 : 1; };
  var orderedSections = activeSections.slice().sort(function (a, b) {
    return empRank(a.emphasis) - empRank(b.emphasis);
  });

  var poolItems = Array.isArray(pool && pool.items) ? pool.items : [];
  var poolPods = Array.isArray(pool && pool.podcasts) ? pool.podcasts : [];
  var activeCityTerms = (profile.cities || [])
    .filter(function (c) { return c && (!c.expires_at || String(c.expires_at) >= todayStr); })
    .map(function (c) { return String(c.name || "").split(",")[0].trim(); })
    .filter(function (n) { return n.length >= 3; });
  var globalTokens = [];
  var usedSlugs = {};
  var editionSections = [];

  for (var sIdx = 0; sIdx < orderedSections.length; sIdx++) {
    var sec = orderedSections[sIdx];
    var domainSet = {};
    for (var d = 0; d < (sec.source_domains || []).length; d++) {
      domainSet[sec.source_domains[d]] = true;
    }
    var isPodcastPulse = sec.slug === "podcast_pulse";
    var isLocalSec = sec.slug === "local_news" || String(sec.slug || "").indexOf("local_") === 0;
    var candidates = [];

    if (!isPodcastPulse) {
      for (var i = 0; i < poolItems.length; i++) {
        var it = poolItems[i];
        if (!it) continue;
        var hay = String(it.title || "") + " " + String(it.snippet || "");
        var cityMatch = false;
        if (isLocalSec && activeCityTerms.length && it.content_type !== "paper") {
          for (var ct = 0; ct < activeCityTerms.length; ct++) {
            if (kwBoundedMatch_(hay, activeCityTerms[ct])) { cityMatch = true; break; }
          }
        }
        if (!domainSet[it.domain] && !cityMatch) continue;
        if (isMutedItem_(it, muteSources, muteEntities)) continue;
        var corrob = Array.isArray(it.corroborating_sources) ? it.corroborating_sources : [];
        var isWireOnly = it.content_type === "article" && !it.full_text_allowed && corrob.length === 0;
        var score = it.tier === "tier_1_primary" ? 4.2 : it.tier === "tier_2_trade" ? 3.2 : 2.2;
        if (cityMatch) score += 5.0;
        score += Math.min(3.5, corrob.length * 1.1);
        if (it.is_peer_reviewed_journal && researchDepth >= 60) score += 2.2;
        if (it.content_type === "paper" && researchDepth >= 70) score += 1.5;

        var matchedLens = "";
        for (var l = 0; l < lenses.length; l++) {
          var lens = lenses[l];
          if (!lens || lens.domain !== it.domain) continue;
          var aspects = lens.aspects || [];
          for (var a = 0; a < aspects.length; a++) {
            var asp = aspects[a];
            if (!asp || !asp.enabled) continue;
            var kws = asp.keywords || [];
            for (var k = 0; k < kws.length; k++) {
              if (kwBoundedMatch_(hay, kws[k])) {
                score += (lens.focus || 2) * 1.3;
                matchedLens = lens.title || lens.anchor;
                break;
              }
            }
          }
        }
        for (var b = 0; b < boostEntities.length; b++) {
          if (kwBoundedMatch_(hay, boostEntities[b])) score += 2.0;
        }
        var outsideScore = (matchedLens ? 0.2 : 1.4) + (it.tier === "tier_1_primary" ? 0.8 : 0.3) + (isWireOnly ? -0.4 : 0.4);
        candidates.push({
          kind: it.content_type || "article",
          title: String(it.title || ""),
          source: String(it.source || "Unknown"),
          url: safeUrl_(it.url),
          domain: String(it.domain || ""),
          tier: it.tier || "tier_2_trade",
          is_wire_only: isWireOnly,
          published_at: String(it.published_at || ""),
          snippet: String(it.snippet || ""),
          corrob: corrob,
          ai_brief: !isWireOnly && it.ai_brief ? it.ai_brief : null,
          podcast_brief: null,
          score: score,
          outside_score: outsideScore,
          lens_label: matchedLens,
          tokens: titleTokens_(it.title)
        });
      }
    }

    if (isPodcastPulse || sec.include_podcasts) {
      for (var p = 0; p < poolPods.length; p++) {
        var pod = poolPods[p];
        if (!pod) continue;
        var pNameLow = String(pod.podcast_name || "").toLowerCase();
        if (mutedPods.indexOf(pNameLow) !== -1) continue;
        var podDomains = Array.isArray(pod.domains) ? pod.domains : [];
        var matchesDom = isPodcastPulse;
        for (var pd = 0; pd < podDomains.length; pd++) {
          if (domainSet[podDomains[pd]]) {
            matchesDom = true;
            break;
          }
        }
        if (!matchesDom) continue;
        var aiPod = pod.ai_takeaways || null;
        var aiTakes = aiPod && Array.isArray(aiPod.takeaways)
          ? aiPod.takeaways.map(function (t) { return String(t || "").trim(); }).filter(Boolean).slice(0, 4)
          : [];
        var excerpt = String(pod.transcript_excerpt || "").trim();
        var fallbackTake = excerpt
          ? clipWords_(excerpt, 36)
          : "New frontier episode on " + pod.podcast_name + ": " + pod.title;
        var takes = aiTakes.length ? aiTakes : [fallbackTake];
        var guest = String((aiPod && aiPod.guest) || pod.guest || pod.podcast_name || "").trim();
        var cred = String((aiPod && aiPod.credibility) || (guest ? guest + " on " + pod.podcast_name : pod.podcast_name)).trim();
        var quote = String((aiPod && aiPod.verbatim_quote) || takes[0]).trim();
        var pScore = favPods.indexOf(pNameLow) !== -1 ? 5.2 : 3.4;
        candidates.push({
          kind: "podcast_brief",
          title: String(pod.title || ""),
          source: String(pod.podcast_name || "Podcast"),
          url: safeUrl_(pod.url),
          domain: podDomains[0] || "tech_ai",
          tier: pod.tier || "tier_2_trade",
          is_wire_only: false,
          published_at: String(pod.published_at || ""),
          snippet: excerpt,
          corrob: [],
          ai_brief: null,
          podcast_brief: {
            guest: guest,
            credibility: cred,
            takeaways: takes,
            verbatim_quote: quote,
            timestamp_label: pod.youtube_video_id ? "Watch Episode on YouTube" : "Open Full Episode",
            jump_url: safeUrl_(pod.youtube_video_id ? "https://www.youtube.com/watch?v=" + encodeURIComponent(pod.youtube_video_id) : pod.url)
          },
          score: pScore,
          outside_score: 0.4,
          lens_label: "",
          tokens: titleTokens_(pod.title)
        });
      }
    }

    candidates.sort(function (a, b) { return b.score - a.score; });

    var limit = Math.max(3, Math.min(18, Number(sec.stories || 6)));
    var picked = [];
    var pubCounts = {};
    var hasPodcast = false;

    for (var cIdx = 0; cIdx < candidates.length && picked.length < limit; cIdx++) {
      var cand = candidates[cIdx];
      var srcKey = cand.source.toLowerCase();
      if ((pubCounts[srcKey] || 0) >= 2 && candidates.length > limit) continue;
      if (!isPodcastPulse && cand.kind === "podcast_brief" && hasPodcast) continue;

      var dup = false;
      for (var g = 0; g < globalTokens.length; g++) {
        if (tokenOverlap_(cand.tokens, globalTokens[g]) >= 0.65) {
          dup = true;
          break;
        }
      }
      if (dup) continue;

      picked.push(cand);
      pubCounts[srcKey] = (pubCounts[srcKey] || 0) + 1;
      if (cand.kind === "podcast_brief") hasPodcast = true;
      globalTokens.push(cand.tokens);
    }

    // Enforce locked Outside Your Bubble slot (1 per section when >= 2 stories)
    var outsideIdx = -1;
    if (picked.length >= 2) {
      var bestOut = -999;
      for (var o = 0; o < picked.length; o++) {
        if (!isPodcastPulse && picked[o].kind === "podcast_brief") continue;
        if (picked[o].outside_score > bestOut) {
          bestOut = picked[o].outside_score;
          outsideIdx = o;
        }
      }
      if (outsideIdx < 0) outsideIdx = picked.length - 1;
    }

    var articles = [];
    for (var aIdx = 0; aIdx < picked.length; aIdx++) {
      var item = picked[aIdx];
      var isOutside = aIdx === outsideIdx;
      var boxHeadline = clipWords_(item.title, 10);
      var shortHook = clipWords_(item.snippet || item.title, 22);
      var summaryParagraphs = [];

      if (item.kind === "podcast_brief" && item.podcast_brief) {
        shortHook = clipWords_(item.podcast_brief.takeaways[0] || item.title, 22);
        summaryParagraphs = [
          "Guest & Context: " + item.podcast_brief.credibility
        ].concat(item.podcast_brief.takeaways).concat(["\\"" + item.podcast_brief.verbatim_quote + "\\""]);
      } else if (item.is_wire_only) {
        // Strict paywall wire rule: NEVER use ai_brief; keep 1 short verified teaser sentence.
        var wireNote = clipWords_(
          item.snippet || (item.source + " reports on " + item.title + ". Read the original paywalled story via the link below."),
          38
        );
        summaryParagraphs = [wireNote];
        shortHook = clipWords_(wireNote, 22);
      } else if (item.ai_brief && Array.isArray(item.ai_brief.paragraphs) && item.ai_brief.paragraphs.length > 0) {
        if (item.ai_brief.headline) boxHeadline = clipWords_(item.ai_brief.headline, 12);
        if (item.ai_brief.hook) shortHook = clipWords_(item.ai_brief.hook, 28);
        for (var ap = 0; ap < item.ai_brief.paragraphs.length; ap++) {
          var para = String(item.ai_brief.paragraphs[ap] || "").trim();
          if (para) summaryParagraphs.push(para);
        }
        var whyMatters = String(item.ai_brief.why_it_matters || "").trim();
        if (whyMatters) summaryParagraphs.push("Why it matters: " + whyMatters);
      } else {
        var cleanSnip = String(item.snippet || "").trim();
        summaryParagraphs = cleanSnip
          ? [clipWords_(cleanSnip, 150)]
          : ["Read the complete original report directly at " + item.source + "."];
      }

      var whySelected = isOutside
        ? "Outside your bubble: broadening signal from " + item.source
        : item.lens_label
          ? "Matches your " + item.lens_label + " lens (" + item.source + ")"
          : item.corrob.length > 0
            ? "Corroborated across " + (item.corrob.length + 1) + " outlets (" + item.source + ")"
            : "Selected for " + sec.title + " (" + item.source + ")";

      articles.push({
        index: aIdx + 1,
        title: item.title,
        box_headline: boxHeadline,
        short_hook: shortHook,
        source: item.source,
        url: item.url,
        content_type: item.kind,
        is_wire_only: item.is_wire_only,
        is_outside_bubble: isOutside,
        why_selected: whySelected,
        summary_paragraphs: summaryParagraphs,
        podcast_brief: item.podcast_brief
      });
    }

    var lead = articles[0];
    var edParas = [];
    if (lead) {
      edParas.push("Leading " + sec.title + " today, " + lead.source + " examines \\"" + lead.title + "\\". " + lead.short_hook);
    }
    if (articles[1]) {
      edParas.push("Also on the beat, " + articles[1].source + " reports \\"" + articles[1].box_headline + "\\".");
    }
    var outArt = null;
    for (var f = 0; f < articles.length; f++) {
      if (articles[f].is_outside_bubble) { outArt = articles[f]; break; }
    }
    if (outArt) {
      edParas.push("Outside your bubble: " + outArt.source + " highlights \\"" + outArt.box_headline + "\\" — " + outArt.why_selected + ".");
    }
    if (!edParas.length) edParas.push("No fresh items matched " + sec.title + " today.");

    var baseSlug = String(sec.slug || ("sec_" + sIdx)).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || ("sec_" + sIdx);
    var uniqueSlug = baseSlug;
    var slugNum = 2;
    while (usedSlugs[uniqueSlug]) {
      uniqueSlug = baseSlug + "_" + slugNum;
      slugNum += 1;
    }
    usedSlugs[uniqueSlug] = true;

    editionSections.push({
      slug: uniqueSlug,
      title: sec.title || "Section",
      hub_teaser: articles.length
        ? clipWords_(articles.slice(0, 2).map(function (x) { return x.box_headline; }).join(" - "), 22)
        : "Fresh stories awaiting the next pool update.",
      editorial_headline: lead ? sec.title + ": " + clipWords_(lead.box_headline, 8) : "Today in " + sec.title,
      editorial_paragraphs: edParas,
      articles: articles
    });
  }

  var frontParas = [];
  for (var fs = 0; fs < Math.min(3, editionSections.length); fs++) {
    var secObj = editionSections[fs];
    if (secObj.articles.length) {
      frontParas.push(
        "In " + secObj.title + ", " + secObj.articles[0].source + " leads with \\"" +
        secObj.articles[0].box_headline + "\\". " + secObj.articles[0].short_hook
      );
    }
  }
  if (!frontParas.length) {
    frontParas.push("Your personalized Morning Gazette compiled cleanly from today's public feed pool.");
  }

  return {
    date: todayStr,
    date_display: formatDateDisplay_(todayStr),
    title: "The Morning Gazette",
    motto: "Calm, Finite & Personal",
    edition_label: "Daily Kindle Edition",
    reader_name: (profile.name || "Reader").trim() || "Reader",
    weather: weatherList && weatherList[0] ? weatherList[0] : null,
    extra_weather: weatherList && weatherList.length > 1 ? weatherList.slice(1) : [],
    watchlist: profile.watchlist || [],
    editors_brief: {
      headline: "Morning Briefing for " + ((profile.name || "Reader").trim() || "Reader"),
      paragraphs: frontParas
    },
    sections: editionSections
  };
}

function xhtmlWrap_(title, body) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>\\n' +
    '<!DOCTYPE html>\\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">\\n' +
    '<head>\\n' +
    '  <meta charset="utf-8" />\\n' +
    '  <title>' + escXml_(title) + '</title>\\n' +
    '  <link rel="stylesheet" type="text/css" href="style.css" />\\n' +
    '</head>\\n' +
    '<body>\\n' +
    body +
    '\\n</body>\\n</html>'
  );
}

function buildEpubBytesFromEdition_(edition) {
  var css =
    'body { font-family: "Bookerly", Georgia, serif; font-size: 0.96em; line-height: 1.42; margin: 0; padding: 0.4em; color: #000000; }\\n' +
    'a { color: #000000; text-decoration: none; } a.ul { text-decoration: underline; }\\n' +
    '.page-break { page-break-before: always; }\\n' +
    '.nav-bar { width: 100%; border-collapse: collapse; border-bottom: 1.5px solid #000000; margin-bottom: 0.5em; font-family: Helvetica, Arial, sans-serif; font-size: 0.72em; font-weight: bold; text-transform: uppercase; }\\n' +
    '.nav-right { text-align: right; }\\n' +
    '.masthead { border-top: 3px solid #000000; border-bottom: 1.5px solid #000000; padding: 0.35em 0; margin-bottom: 0.5em; text-align: center; }\\n' +
    '.m-title { font-size: 1.45em; font-weight: bold; letter-spacing: 0.05em; margin: 0; }\\n' +
    '.m-date { font-family: Helvetica, Arial, sans-serif; font-size: 0.72em; font-weight: bold; text-transform: uppercase; margin: 0.2em 0 0 0; }\\n' +
    '.kicker { font-family: Helvetica, Arial, sans-serif; font-size: 0.72em; font-weight: bold; text-transform: uppercase; letter-spacing: 0.05em; margin: 0 0 0.2em 0; }\\n' +
    '.badge { display: inline-block; border: 1px solid #000000; padding: 0.05em 0.3em; font-family: Helvetica, Arial, sans-serif; font-size: 0.68em; font-weight: bold; text-transform: uppercase; margin-right: 0.3em; }\\n' +
    '.headline { font-size: 1.25em; font-weight: bold; line-height: 1.18; margin: 0 0 0.35em 0; }\\n' +
    '.body-p { margin: 0 0 0.55em 0; text-align: justify; }\\n' +
    '.why-box { border-left: 3px solid #000000; padding-left: 0.55em; margin: 0.35em 0 0.5em 0; font-family: Helvetica, Arial, sans-serif; font-size: 0.78em; }\\n' +
    '.grid-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 0.4em; }\\n' +
    '.grid-cell { width: 50%; border: 1.5px solid #000000; vertical-align: top; padding: 0.45em; }\\n' +
    '.card-title { font-weight: bold; font-size: 0.96em; margin: 0.15em 0 0.25em 0; }\\n' +
    '.card-hook { font-size: 0.84em; margin: 0; }\\n' +
    '.info-box { border: 1.5px solid #000000; padding: 0.45em; margin-bottom: 0.45em; font-size: 0.86em; }\\n';

  var cleanReader = stripLoneSurrogates_(edition.reader_name || "").trim();
  var asciiSlug = cleanReader.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  var readerSlug = asciiSlug || (cleanReader ? "r-" + shortHash_(cleanReader) : "");
  var bookId = readerSlug
    ? "urn:uuid:morning-gazette-" + edition.date + "-" + readerSlug
    : "urn:uuid:morning-gazette-" + edition.date;
  var docTitle = cleanReader && cleanReader.toLowerCase() !== "reader"
    ? escXml_(edition.title) + " &#8212; " + escXml_(cleanReader) + " (" + escXml_(edition.date) + ")"
    : escXml_(edition.title) + " (" + escXml_(edition.date) + ")";
  var rawDocTitle = cleanReader && cleanReader.toLowerCase() !== "reader"
    ? edition.title + " - " + cleanReader + " (" + edition.date + ")"
    : edition.title + " (" + edition.date + ")";
  var modifiedIso = new Date().toISOString().replace(/\\.\\d{3}Z$/, "Z");

  // Front Page
  var frontBody =
    '<table class="nav-bar"><tr><td>' + escXml_(edition.edition_label) +
    '</td><td class="nav-right"><a class="ul" href="p2_hub.xhtml">Sections Hub &#8594;</a></td></tr></table>\\n' +
    '<div class="masthead"><p class="m-title">' + escXml_(edition.title.toUpperCase()) + '</p>' +
    '<p class="m-date">' + escXml_(edition.date_display) + ' &#183; ' + escXml_(edition.motto) + '</p></div>\\n' +
    '<p class="kicker">Front Page Editorial Morning Summary</p>\\n' +
    '<h1 class="headline">' + escXml_(edition.editors_brief.headline) + '</h1>\\n' +
    edition.editors_brief.paragraphs.map(function (p) { return '<p class="body-p">' + escXml_(p) + '</p>'; }).join("\\n");

  // Hub Page
  var weatherBits = [];
  if (edition.weather) {
    weatherBits.push(
      '<p><strong>' + escXml_(edition.weather.location) + ':</strong> ' +
      escXml_(edition.weather.current_temp) + '&#176;' + escXml_(edition.weather.unit_symbol) +
      ' (' + escXml_(edition.weather.condition) + ', H ' + escXml_(edition.weather.high) +
      '&#176; / L ' + escXml_(edition.weather.low) + '&#176;)</p>'
    );
  }
  for (var ew = 0; ew < (edition.extra_weather || []).length; ew++) {
    var w = edition.extra_weather[ew];
    weatherBits.push('<p><strong>' + escXml_(w.location) + ':</strong> ' + escXml_(w.current_temp) + '&#176;' + escXml_(w.unit_symbol) + ' (' + escXml_(w.condition) + ')</p>');
  }
  if (edition.watchlist && edition.watchlist.length) {
    weatherBits.push('<p><strong>Watchlist:</strong> ' + edition.watchlist.map(escXml_).join(" &#183; ") + '</p>');
  }
  var hubRows = [];
  for (var r = 0; r < edition.sections.length; r += 2) {
    var leftSec = edition.sections[r];
    var rightSec = edition.sections[r + 1];
    var cell = function (s) {
      if (!s) return '<td class="grid-cell"></td>';
      return '<td class="grid-cell"><a href="sec_' + escXml_(s.slug) + '.xhtml">' +
        '<p class="kicker">' + escXml_(s.articles.length) + ' Stories</p>' +
        '<p class="card-title">' + escXml_(s.title) + '</p>' +
        '<p class="card-hook">' + escXml_(s.hub_teaser) + '</p></a></td>';
    };
    hubRows.push('<tr>' + cell(leftSec) + cell(rightSec) + '</tr>');
  }
  var hubGridHtml = hubRows.length
    ? '<table class="grid-table">' + hubRows.join("\\n") + '</table>'
    : '<p class="body-p">No sections configured in today&#39;s edition.</p>';
  var hubBody =
    '<table class="nav-bar"><tr><td><a class="ul" href="p1_front.xhtml">&#8592; Front Page</a></td>' +
    '<td class="nav-right">Weather, Watchlist &amp; Sections</td></tr></table>\\n' +
    (weatherBits.length ? '<div class="info-box">' + weatherBits.join("") + '</div>\\n' : '') +
    '<p class="kicker">Today&#39;s Sections</p>\\n' + hubGridHtml;

  var entries = [
    { name: "mimetype", data: "application/epub+zip" },
    {
      name: "META-INF/container.xml",
      data:
        '<?xml version="1.0" encoding="utf-8"?>\\n' +
        '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\\n' +
        '  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" /></rootfiles>\\n' +
        '</container>'
    },
    { name: "OEBPS/style.css", data: css },
    { name: "OEBPS/p1_front.xhtml", data: xhtmlWrap_(rawDocTitle + " - Front Page", frontBody) },
    { name: "OEBPS/p2_hub.xhtml", data: xhtmlWrap_(rawDocTitle + " - Sections Hub", hubBody) }
  ];

  for (var s = 0; s < edition.sections.length; s++) {
    var sec = edition.sections[s];
    var renderTags = function (art) {
      var tags = [];
      if (art.is_outside_bubble) tags.push('<span class="badge">Outside Your Bubble</span>');
      if (art.content_type === "podcast_brief") tags.push('<span class="badge">Podcast Brief</span>');
      if (art.is_wire_only) tags.push('<span class="badge">Wire</span>');
      return tags.join(" ");
    };
    var storyRows = [];
    for (var sr = 0; sr < sec.articles.length; sr += 2) {
      var a1 = sec.articles[sr];
      var a2 = sec.articles[sr + 1];
      var scell = function (art) {
        if (!art) return '<td class="grid-cell"></td>';
        return '<td class="grid-cell"><a href="#art-' + art.index + '">' +
          '<p class="kicker">' + renderTags(art) + ' ' + escXml_(art.source) + '</p>' +
          '<p class="card-title">' + art.index + '. ' + escXml_(art.box_headline) + '</p>' +
          '<p class="card-hook">' + escXml_(art.short_hook) + '</p></a></td>';
      };
      storyRows.push('<tr>' + scell(a1) + scell(a2) + '</tr>');
    }
    var briefsHtml = sec.articles.map(function (art) {
      var detail = "";
      if (art.content_type === "podcast_brief" && art.podcast_brief) {
        var pb = art.podcast_brief;
        detail =
          '<p class="body-p"><strong>Guest &amp; Credibility:</strong> ' + escXml_(pb.credibility) + '</p>\\n' +
          pb.takeaways.map(function (t) { return '<p class="body-p">&#8226; ' + escXml_(t) + '</p>'; }).join("\\n") +
          '\\n<p class="body-p"><em>"' + escXml_(pb.verbatim_quote) + '"</em></p>' +
          (pb.jump_url ? '\\n<p class="body-p"><a class="ul" href="' + escXml_(pb.jump_url) + '">' + escXml_(pb.timestamp_label) + '</a></p>' : '');
      } else {
        detail = art.summary_paragraphs.map(function (p) { return '<p class="body-p">' + escXml_(p) + '</p>'; }).join("\\n");
      }
      return (
        '<div class="page-break" id="art-' + art.index + '">' +
        '<table class="nav-bar"><tr><td><a class="ul" href="#stories-grid">&#8592; ' + escXml_(sec.title) + ' Grid</a></td>' +
        '<td class="nav-right"><a class="ul" href="p2_hub.xhtml">Hub</a></td></tr></table>' +
        '<p class="kicker">' + renderTags(art) + ' ' + escXml_(art.source) + '</p>' +
        '<h2 class="headline">' + escXml_(art.title) + '</h2>' +
        '<p class="why-box"><strong>Why selected:</strong> ' + escXml_(art.why_selected) + '</p>' +
        detail +
        (art.url ? '<p class="kicker">Original link: <a class="ul" href="' + escXml_(art.url) + '">' + escXml_(art.source) + '</a></p>' : '') +
        '</div>'
      );
    }).join("\\n");

    var storyGridHtml = storyRows.length
      ? '<table class="grid-table">' + storyRows.join("\\n") + '</table>'
      : '<p class="body-p">No fresh stories matched this section today.</p>';
    var secBody =
      '<table class="nav-bar"><tr><td><a class="ul" href="p2_hub.xhtml">&#8592; Sections Hub</a></td>' +
      '<td class="nav-right"><a class="ul" href="#stories-grid">Stories Grid &#8594;</a></td></tr></table>\\n' +
      '<p class="kicker">' + escXml_(sec.title) + ' &#8212; Section Editorial</p>\\n' +
      '<h1 class="headline">' + escXml_(sec.editorial_headline) + '</h1>\\n' +
      sec.editorial_paragraphs.map(function (p) { return '<p class="body-p">' + escXml_(p) + '</p>'; }).join("\\n") +
      '\\n<div class="page-break" id="stories-grid">' + storyGridHtml + '</div>\\n' +
      briefsHtml;

    entries.push({
      name: "OEBPS/sec_" + sec.slug + ".xhtml",
      data: xhtmlWrap_(rawDocTitle + " - " + sec.title, secBody)
    });
  }

  var navItems = [
    '<li><a href="p1_front.xhtml">Front Page Editorial</a></li>',
    '<li><a href="p2_hub.xhtml">Weather, Watchlist &amp; Sections Hub</a></li>'
  ].concat(edition.sections.map(function (sec) {
    return '<li><a href="sec_' + escXml_(sec.slug) + '.xhtml">' + escXml_(sec.title) + '</a></li>';
  })).join("\\n      ");

  entries.push({
    name: "OEBPS/nav.xhtml",
    data: xhtmlWrap_("Contents", '<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>\\n      ' + navItems + '\\n    </ol></nav>')
  });

  var navPts = [
    { id: "p1", label: "Front Page Editorial", src: "p1_front.xhtml" },
    { id: "p2", label: "Sections Hub", src: "p2_hub.xhtml" }
  ].concat(edition.sections.map(function (sec) {
    return { id: "sec_" + sec.slug, label: sec.title, src: "sec_" + sec.slug + ".xhtml" };
  }));
  var ncxXml =
    '<?xml version="1.0" encoding="utf-8"?>\\n' +
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">\\n' +
    '  <head><meta name="dtb:uid" content="' + escXml_(bookId) + '" /><meta name="dtb:depth" content="1" /></head>\\n' +
    '  <docTitle><text>' + escXml_(rawDocTitle) + '</text></docTitle>\\n  <navMap>\\n' +
    navPts.map(function (pt, idx) {
      return '    <navPoint id="' + escXml_(pt.id) + '" playOrder="' + (idx + 1) + '"><navLabel><text>' + escXml_(pt.label) + '</text></navLabel><content src="' + escXml_(pt.src) + '" /></navPoint>';
    }).join("\\n") +
    '\\n  </navMap>\\n</ncx>';
  entries.push({ name: "OEBPS/toc.ncx", data: ncxXml });

  var manifestItems = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />',
    '<item id="css" href="style.css" media-type="text/css" />',
    '<item id="p1_front" href="p1_front.xhtml" media-type="application/xhtml+xml" />',
    '<item id="p2_hub" href="p2_hub.xhtml" media-type="application/xhtml+xml" />'
  ].concat(edition.sections.map(function (sec) {
    return '<item id="sec_' + escXml_(sec.slug) + '" href="sec_' + escXml_(sec.slug) + '.xhtml" media-type="application/xhtml+xml" />';
  })).join("\\n    ");

  var spineItems = [
    '<itemref idref="p1_front" />',
    '<itemref idref="p2_hub" />'
  ].concat(edition.sections.map(function (sec) {
    return '<itemref idref="sec_' + escXml_(sec.slug) + '" />';
  })).join("\\n    ");

  var opfXml =
    '<?xml version="1.0" encoding="utf-8"?>\\n' +
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="BookId" xml:lang="en">\\n' +
    '  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\\n' +
    '    <dc:identifier id="BookId">' + escXml_(bookId) + '</dc:identifier>\\n' +
    '    <dc:title>' + docTitle + '</dc:title>\\n' +
    '    <dc:creator>' + escXml_(edition.reader_name) + '</dc:creator>\\n' +
    '    <dc:language>en</dc:language>\\n' +
    '    <meta property="dcterms:modified">' + escXml_(modifiedIso) + '</meta>\\n' +
    '  </metadata>\\n' +
    '  <manifest>\\n    ' + manifestItems + '\\n  </manifest>\\n' +
    '  <spine toc="ncx">\\n    ' + spineItems + '\\n  </spine>\\n' +
    '</package>';
  entries.push({ name: "OEBPS/content.opf", data: opfXml });

  return buildStoredZipBytes_(entries);
}

function buildKindleEpubFromPool_(pool, weatherList) {
  var edition = compileEditionForKindle_(pool, BLUEPRINT, weatherList || []);
  var bytes = buildEpubBytesFromEdition_(edition);
  return {
    edition: edition,
    bytes: bytes,
    filename: "morning-gazette-" + edition.date + ".epub"
  };
}

function utf8ToBytes_(str) {
  var input = String(str == null ? "" : str);
  var out = [];
  for (var i = 0; i < input.length; i++) {
    var cp = input.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      if (i + 1 < input.length) {
        var next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
          i += 1;
        } else {
          cp = 0xfffd;
        }
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function crc32Bytes_(bytes) {
  var crc = 0xffffffff;
  for (var i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (var bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeU16_(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
}

function writeU32_(buf, off, val) {
  buf[off] = val & 0xff;
  buf[off + 1] = (val >>> 8) & 0xff;
  buf[off + 2] = (val >>> 16) & 0xff;
  buf[off + 3] = (val >>> 24) & 0xff;
}

/**
 * Pure-JS PKZIP STORE (method 0) + CRC32 builder so "mimetype" stays uncompressed at offset 30.
 * (Apps Script Utilities.zip compresses mimetype and fails strict EPUB 3 validators.)
 */
function buildStoredZipBytes_(entries) {
  var items = [];
  var localTotal = 0;
  var cdTotal = 0;
  for (var i = 0; i < entries.length; i++) {
    var nameBytes = utf8ToBytes_(entries[i].name);
    var dataBytes = entries[i].data instanceof Uint8Array ? entries[i].data : utf8ToBytes_(entries[i].data);
    var isAscii = true;
    for (var k = 0; k < nameBytes.length; k++) {
      if (nameBytes[k] >= 0x80) { isAscii = false; break; }
    }
    items.push({
      nameBytes: nameBytes,
      dataBytes: dataBytes,
      crc: crc32Bytes_(dataBytes),
      flags: isAscii ? 0x0000 : 0x0800,
      localOffset: localTotal
    });
    localTotal += 30 + nameBytes.length + dataBytes.length;
    cdTotal += 46 + nameBytes.length;
  }
  var out = new Uint8Array(localTotal + cdTotal + 22);
  var pos = 0;
  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    writeU32_(out, pos, 0x04034b50);
    writeU16_(out, pos + 4, 20);
    writeU16_(out, pos + 6, it.flags);
    writeU16_(out, pos + 8, 0);
    writeU16_(out, pos + 10, 0x0000);
    writeU16_(out, pos + 12, 0x5421);
    writeU32_(out, pos + 14, it.crc);
    writeU32_(out, pos + 18, it.dataBytes.length);
    writeU32_(out, pos + 22, it.dataBytes.length);
    writeU16_(out, pos + 26, it.nameBytes.length);
    writeU16_(out, pos + 28, 0);
    pos += 30;
    out.set(it.nameBytes, pos);
    pos += it.nameBytes.length;
    out.set(it.dataBytes, pos);
    pos += it.dataBytes.length;
  }
  var cdStart = pos;
  for (var c = 0; c < items.length; c++) {
    var ci = items[c];
    writeU32_(out, pos, 0x02014b50);
    writeU16_(out, pos + 4, 20);
    writeU16_(out, pos + 6, 20);
    writeU16_(out, pos + 8, ci.flags);
    writeU16_(out, pos + 10, 0);
    writeU16_(out, pos + 12, 0x0000);
    writeU16_(out, pos + 14, 0x5421);
    writeU32_(out, pos + 16, ci.crc);
    writeU32_(out, pos + 20, ci.dataBytes.length);
    writeU32_(out, pos + 24, ci.dataBytes.length);
    writeU16_(out, pos + 28, ci.nameBytes.length);
    writeU16_(out, pos + 30, 0);
    writeU16_(out, pos + 32, 0);
    writeU16_(out, pos + 34, 0);
    writeU16_(out, pos + 36, 0);
    writeU32_(out, pos + 38, 0);
    writeU32_(out, pos + 42, ci.localOffset);
    pos += 46;
    out.set(ci.nameBytes, pos);
    pos += ci.nameBytes.length;
  }
  writeU32_(out, pos, 0x06054b50);
  writeU16_(out, pos + 4, 0);
  writeU16_(out, pos + 6, 0);
  writeU16_(out, pos + 8, items.length);
  writeU16_(out, pos + 10, items.length);
  writeU32_(out, pos + 12, cdTotal);
  writeU32_(out, pos + 16, cdStart);
  writeU16_(out, pos + 20, 0);
  return out;
}
`;
}
