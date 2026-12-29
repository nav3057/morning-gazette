import {
  hasPrototypePollutionKeys,
  validateBlueprint,
  type Blueprint,
  type Edition,
  type TasteProfile,
} from "../schema/blueprint";

export const DB_NAME = "morning_gazette_db";
export const DB_VERSION = 1;

export const STORES = [
  "blueprints",
  "snapshots",
  "editions",
  "seen_articles",
  "taste_profile",
  "settings",
] as const;

export type StoreName = (typeof STORES)[number];

export interface BlueprintSnapshot {
  id: string;
  created_at: string;
  summary: string;
  blueprint: Blueprint;
}

export interface SeenArticleRecord {
  key: string;
  url: string;
  title_norm: string;
  seen_at: string;
}

export interface ExportedState {
  schema_version: "1.0";
  exported_at: string;
  stores: {
    blueprints: Array<{ id: string; blueprint: Blueprint; updated_at: string }>;
    snapshots: BlueprintSnapshot[];
    editions: Edition[];
    seen_articles: SeenArticleRecord[];
    taste_profile: Array<{ id: string } & TasteProfile>;
    settings: Array<{ key: string; value: unknown }>;
  };
}

const memoryFallback: Record<StoreName, Map<string, unknown>> = {
  blueprints: new Map(),
  snapshots: new Map(),
  editions: new Map(),
  seen_articles: new Map(),
  taste_profile: new Map(),
  settings: new Map(),
};

function hasIndexedDB(): boolean {
  return typeof indexedDB !== "undefined";
}

function keyPathFor(store: StoreName): string {
  switch (store) {
    case "blueprints":
    case "snapshots":
    case "taste_profile":
      return "id";
    case "editions":
      return "date";
    case "seen_articles":
    case "settings":
      return "key";
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!hasIndexedDB()) {
    return Promise.reject(new Error("IndexedDB unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const storeName of STORES) {
        if (!db.objectStoreNames.contains(storeName)) {
          db.createObjectStore(storeName, { keyPath: keyPathFor(storeName) });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB"));
  });
  return dbPromise;
}

async function getRecord<T>(store: StoreName, key: string): Promise<T | null> {
  if (!hasIndexedDB()) {
    return (memoryFallback[store].get(key) as T | undefined) ?? null;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function putRecord<T extends Record<string, unknown>>(
  store: StoreName,
  value: T
): Promise<void> {
  const kp = keyPathFor(store);
  const keyVal = String(value[kp] ?? "");
  if (!hasIndexedDB()) {
    memoryFallback[store].set(keyVal, structuredClone(value));
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function deleteRecord(store: StoreName, key: string): Promise<void> {
  if (!hasIndexedDB()) {
    memoryFallback[store].delete(key);
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllRecords<T>(store: StoreName): Promise<T[]> {
  if (!hasIndexedDB()) {
    return Array.from(memoryFallback[store].values()) as T[];
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readonly");
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function clearStore(store: StoreName): Promise<void> {
  if (!hasIndexedDB()) {
    memoryFallback[store].clear();
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    tx.objectStore(store).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const BP_BACKUP_STORAGE_KEY = "mg_bp_backup_v1";

export async function getBlueprint(): Promise<Blueprint | null> {
  try {
    const rec = await getRecord<{ id: string; blueprint: Blueprint }>("blueprints", "current");
    if (rec?.blueprint) return rec.blueprint;
  } catch {
    // Fall back to localStorage backup mirror if IndexedDB had a transient reload failure
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(BP_BACKUP_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Blueprint;
        if (validateBlueprint(parsed).valid) {
          return parsed;
        }
      }
    }
  } catch {
    // ignore corrupt fallback
  }
  return null;
}

export async function saveBlueprint(blueprint: Blueprint): Promise<void> {
  const check = validateBlueprint(blueprint);
  if (!check.valid) {
    throw new Error(`Invalid blueprint: ${check.errors.join("; ")}`);
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(BP_BACKUP_STORAGE_KEY, JSON.stringify(blueprint));
    }
  } catch {
    // ignore storage quota errors
  }
  await putRecord("blueprints", {
    id: "current",
    blueprint,
    updated_at: new Date().toISOString(),
  });
}

export async function listSnapshots(): Promise<BlueprintSnapshot[]> {
  const items = await getAllRecords<BlueprintSnapshot>("snapshots");
  return items.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function pushSnapshot(
  blueprint: Blueprint,
  summary: string
): Promise<BlueprintSnapshot> {
  const snap: BlueprintSnapshot = {
    id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    created_at: new Date().toISOString(),
    summary,
    blueprint: structuredClone(blueprint),
  };
  await putRecord("snapshots", snap as unknown as Record<string, unknown>);
  const all = await listSnapshots();
  if (all.length > 20) {
    for (const stale of all.slice(20)) {
      await deleteRecord("snapshots", stale.id);
    }
  }
  return snap;
}

export async function popSnapshot(): Promise<BlueprintSnapshot | null> {
  const all = await listSnapshots();
  if (!all.length) return null;
  const latest = all[0];
  await deleteRecord("snapshots", latest.id);
  return latest;
}

export async function getEdition(dateStr: string): Promise<Edition | null> {
  return getRecord<Edition>("editions", dateStr);
}

export async function saveEdition(edition: Edition): Promise<void> {
  await putRecord("editions", edition as unknown as Record<string, unknown>);
}

export async function listEditions(): Promise<Edition[]> {
  const all = await getAllRecords<Edition>("editions");
  return all.sort((a, b) => b.date.localeCompare(a.date));
}

export function normalizeArticleKey(url: string, title: string): string {
  const cleanUrl = (url || "").split("?")[0].trim().toLowerCase();
  const cleanTitle = (title || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 64);
  return cleanUrl ? `u:${cleanUrl}` : `t:${cleanTitle}`;
}

export async function getSeenKeys(
  retentionDays = 14,
  excludeToday = true
): Promise<Set<string>> {
  const rows = await getAllRecords<SeenArticleRecord>("seen_articles");
  const cutoff = Date.now() - retentionDays * 86_400_000;
  const todayStr = new Date().toISOString().slice(0, 10);
  const keys = new Set<string>();
  for (const r of rows) {
    const ts = Date.parse(r.seen_at || "");
    if (!Number.isNaN(ts) && ts < cutoff) {
      await deleteRecord("seen_articles", r.key);
      continue;
    }
    if (excludeToday && (r.seen_at || "").slice(0, 10) === todayStr) {
      continue;
    }
    keys.add(r.key);
    if (r.title_norm) keys.add(`t:${r.title_norm}`);
  }
  return keys;
}

export async function recordSeenArticles(edition: Edition): Promise<void> {
  const nowIso = new Date().toISOString();
  for (const sec of edition.sections || []) {
    if (sec.kind !== "news") continue;
    for (const art of sec.articles || []) {
      const titleNorm = (art.title || "").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 64);
      const key = normalizeArticleKey(art.url || "", art.title || "");
      await putRecord("seen_articles", {
        key,
        url: art.url || "",
        title_norm: titleNorm,
        seen_at: nowIso,
      });
    }
  }
}

export function createEmptyTasteProfile(): TasteProfile {
  return {
    liked_domains: {},
    skipped_domains: {},
    liked_keywords: {},
    muted_sources: [],
    liked_articles: [],
    skipped_articles: [],
    read_history: [],
    section_visits: {},
    passive_tracking_enabled: true,
  };
}

export async function getTasteProfile(): Promise<TasteProfile> {
  const rec = await getRecord<({ id: string } & TasteProfile)>("taste_profile", "current");
  if (!rec) return createEmptyTasteProfile();
  return {
    liked_domains: rec.liked_domains || {},
    skipped_domains: rec.skipped_domains || {},
    liked_keywords: rec.liked_keywords || {},
    muted_sources: rec.muted_sources || [],
    liked_articles: rec.liked_articles || [],
    skipped_articles: rec.skipped_articles || [],
    read_history: Array.isArray(rec.read_history) ? rec.read_history : [],
    section_visits: rec.section_visits || {},
    passive_tracking_enabled: rec.passive_tracking_enabled !== false,
    last_checkin_date: rec.last_checkin_date,
  };
}

export async function saveTasteProfile(profile: TasteProfile): Promise<void> {
  await putRecord("taste_profile", {
    id: "current",
    ...profile,
  });
}

export async function getSetting<T = string>(key: string): Promise<T | null> {
  const rec = await getRecord<{ key: string; value: T }>("settings", key);
  return rec ? rec.value : null;
}

export async function setSetting<T = string>(key: string, value: T): Promise<void> {
  if (value === null || value === undefined || value === "") {
    await deleteRecord("settings", key);
    return;
  }
  await putRecord("settings", { key, value });
}

export async function clearAllState(): Promise<void> {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(BP_BACKUP_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  for (const store of STORES) {
    await clearStore(store);
  }
}

/**
 * Clears ONLY cached editions & browser CacheStorage (keeping user Blueprint, API key & Taste Profile).
 */
export async function clearEditionCacheOnly(): Promise<void> {
  await clearStore("editions");
  if (typeof window !== "undefined" && "caches" in window) {
    try {
      const names = await window.caches.keys();
      await Promise.all(names.map((n) => window.caches.delete(n)));
    } catch {
      // ignore CacheStorage restrictions
    }
  }
}

/**
 * Nuclear browser reset for fast debugging: wipes IndexedDB, CacheStorage, Service Workers, and web storage.
 */
export async function hardResetBrowserApp(): Promise<void> {
  await clearAllState();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore storage errors
    }
    if ("caches" in window) {
      try {
        const names = await window.caches.keys();
        await Promise.all(names.map((n) => window.caches.delete(n)));
      } catch {
        // ignore
      }
    }
    if ("serviceWorker" in navigator) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      } catch {
        // ignore
      }
    }
  }
}

const REDACTED_EXPORT_SETTING_KEYS = new Set([
  "gemini_api_key",
  "kindle_relay_subscription",
  "kindle_delivery_prefs",
]);

export async function exportAllState(): Promise<ExportedState> {
  const [blueprints, snapshots, editions, seen_articles, taste_profile, rawSettings] =
    await Promise.all([
      getAllRecords<{ id: string; blueprint: Blueprint; updated_at: string }>("blueprints"),
      getAllRecords<BlueprintSnapshot>("snapshots"),
      getAllRecords<Edition>("editions"),
      getAllRecords<SeenArticleRecord>("seen_articles"),
      getAllRecords<{ id: string } & TasteProfile>("taste_profile"),
      getAllRecords<{ key: string; value: unknown }>("settings"),
    ]);

  // Never export secret API keys in plaintext JSON backup files
  const settings = rawSettings.filter((s) => !REDACTED_EXPORT_SETTING_KEYS.has(s.key));

  return {
    schema_version: "1.0",
    exported_at: new Date().toISOString(),
    stores: {
      blueprints,
      snapshots,
      editions,
      seen_articles,
      taste_profile,
      settings,
    },
  };
}

export async function importAllState(rawJson: string | ExportedState): Promise<{
  importedCounts: Record<StoreName, number>;
}> {
  if (typeof rawJson === "string" && rawJson.length > 12_000_000) {
    throw new Error("Import file exceeds 12 MB safety limit.");
  }
  const parsed: ExportedState =
    typeof rawJson === "string" ? (JSON.parse(rawJson) as ExportedState) : rawJson;

  if (!parsed || typeof parsed !== "object" || !parsed.stores) {
    throw new Error("Invalid Morning Gazette export payload.");
  }
  if (hasPrototypePollutionKeys(parsed)) {
    throw new Error("Rejected import payload containing unsafe object keys.");
  }

  for (const bpEntry of (parsed.stores.blueprints || []).slice(0, 5)) {
    if (bpEntry?.blueprint) {
      const check = validateBlueprint(bpEntry.blueprint);
      if (!check.valid) {
        throw new Error(`Imported blueprint failed validation: ${check.errors.join("; ")}`);
      }
    }
  }
  for (const snap of (parsed.stores.snapshots || []).slice(0, 30)) {
    if (snap?.blueprint) {
      const check = validateBlueprint(snap.blueprint);
      if (!check.valid) {
        throw new Error(`Imported snapshot failed validation: ${check.errors.join("; ")}`);
      }
    }
  }

  // Preserve locally stored secrets/tokens across backup restore; never import third-party keys
  const existingApiKey = await getSetting<string>("gemini_api_key");
  const existingRelaySub = await getSetting<unknown>("kindle_relay_subscription");
  const existingKindlePrefs = await getSetting<unknown>("kindle_delivery_prefs");

  await clearAllState();

  const counts: Record<StoreName, number> = {
    blueprints: 0,
    snapshots: 0,
    editions: 0,
    seen_articles: 0,
    taste_profile: 0,
    settings: 0,
  };

  for (const item of (parsed.stores.blueprints || []).slice(0, 5)) {
    await putRecord("blueprints", item as unknown as Record<string, unknown>);
    counts.blueprints += 1;
  }
  for (const item of (parsed.stores.snapshots || []).slice(0, 30)) {
    await putRecord("snapshots", item as unknown as Record<string, unknown>);
    counts.snapshots += 1;
  }
  for (const item of (parsed.stores.editions || []).slice(0, 60)) {
    await putRecord("editions", item as unknown as Record<string, unknown>);
    counts.editions += 1;
  }
  for (const item of (parsed.stores.seen_articles || []).slice(0, 5000)) {
    await putRecord("seen_articles", item as unknown as Record<string, unknown>);
    counts.seen_articles += 1;
  }
  for (const item of (parsed.stores.taste_profile || []).slice(0, 5)) {
    await putRecord("taste_profile", item as unknown as Record<string, unknown>);
    counts.taste_profile += 1;
  }
  for (const item of (parsed.stores.settings || []).slice(0, 50)) {
    if (item && typeof item.key === "string" && REDACTED_EXPORT_SETTING_KEYS.has(item.key)) {
      continue;
    }
    await putRecord("settings", item as unknown as Record<string, unknown>);
    counts.settings += 1;
  }
  if (existingApiKey) {
    await setSetting("gemini_api_key", existingApiKey);
  }
  if (existingRelaySub) {
    await setSetting("kindle_relay_subscription", existingRelaySub);
  }
  if (existingKindlePrefs) {
    await setSetting("kindle_delivery_prefs", existingKindlePrefs);
  }

  return { importedCounts: counts };
}
