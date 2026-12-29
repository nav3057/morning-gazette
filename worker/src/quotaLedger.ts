/**
 * SQLite-backed Durable Object for atomic House AI quota & rate-limit accounting.
 * Compatible with Cloudflare Workers Free plan (`new_sqlite_classes`).
 */

export interface QuotaCheckRequest {
  action: "consume_generate" | "consume_fetch" | "record_metric" | "health";
  day: string;
  userHash?: string;
  ipHash?: string;
  buildId?: string;
  userFreeBuilds?: number;
  maxCallsPerBuild?: number;
  globalLimit?: number;
  ipDailyGenerateLimit?: number;
  ipDailyFetchLimit?: number;
  isTestMode?: boolean;
  isOwnerBypass?: boolean;
  metricStatus?: "ok_200" | "err_429" | "err_5xx";
}

export interface QuotaCheckResponse {
  allowed: boolean;
  scope?: "user" | "ip" | "global" | "build" | "fetch_ip";
  limit?: number;
  remaining_free_builds?: number;
  global_calls_today: number;
  global_calls_remaining: number;
  metrics_today?: { ok_200: number; err_429: number; err_5xx: number };
}

export class QuotaLedgerDO {
  private ctx: DurableObjectState;
  private initialized = false;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS global_daily (
        day TEXT PRIMARY KEY,
        calls INTEGER NOT NULL DEFAULT 0,
        ok_200 INTEGER NOT NULL DEFAULT 0,
        err_429 INTEGER NOT NULL DEFAULT 0,
        err_5xx INTEGER NOT NULL DEFAULT 0
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS user_builds (
        user_hash TEXT NOT NULL,
        build_id TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        updated_day TEXT NOT NULL,
        PRIMARY KEY (user_hash, build_id)
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS ip_daily (
        ip_hash TEXT NOT NULL,
        day TEXT NOT NULL,
        generate_calls INTEGER NOT NULL DEFAULT 0,
        fetch_calls INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (ip_hash, day)
      )
    `);
    this.initialized = true;
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const body = (await request.json()) as QuotaCheckRequest;
    const day = body.day || new Date().toISOString().slice(0, 10);

    const getGlobalRow = () => {
      const rows = sql
        .exec(`SELECT calls, ok_200, err_429, err_5xx FROM global_daily WHERE day = ?`, day)
        .toArray();
      if (rows.length === 0) return { calls: 0, ok_200: 0, err_429: 0, err_5xx: 0 };
      const r = rows[0];
      return {
        calls: Number(r.calls || 0),
        ok_200: Number(r.ok_200 || 0),
        err_429: Number(r.err_429 || 0),
        err_5xx: Number(r.err_5xx || 0),
      };
    };

    if (body.action === "health") {
      const g = getGlobalRow();
      const globalLimit = Math.max(10, Number(body.globalLimit || 250));
      return Response.json({
        allowed: true,
        global_calls_today: g.calls,
        global_calls_remaining: Math.max(0, globalLimit - g.calls),
        metrics_today: { ok_200: g.ok_200, err_429: g.err_429, err_5xx: g.err_5xx },
      } satisfies QuotaCheckResponse);
    }

    if (body.action === "record_metric") {
      const col =
        body.metricStatus === "ok_200"
          ? "ok_200"
          : body.metricStatus === "err_429"
            ? "err_429"
            : "err_5xx";
      sql.exec(
        `INSERT INTO global_daily (day, calls, ${col}) VALUES (?, 0, 1)
         ON CONFLICT(day) DO UPDATE SET ${col} = ${col} + 1`,
        day
      );
      const g = getGlobalRow();
      return Response.json({
        allowed: true,
        global_calls_today: g.calls,
        global_calls_remaining: Math.max(0, Number(body.globalLimit || 250) - g.calls),
        metrics_today: { ok_200: g.ok_200, err_429: g.err_429, err_5xx: g.err_5xx },
      } satisfies QuotaCheckResponse);
    }

    if (body.action === "consume_fetch") {
      const ipHash = body.ipHash || "anon";
      const limit = Math.max(20, Number(body.ipDailyFetchLimit || 120));
      const g = getGlobalRow();
      if (body.isOwnerBypass || body.isTestMode) {
        return Response.json({
          allowed: true,
          global_calls_today: g.calls,
          global_calls_remaining: Math.max(0, Number(body.globalLimit || 250) - g.calls),
        } satisfies QuotaCheckResponse);
      }
      const rows = sql
        .exec(`SELECT fetch_calls FROM ip_daily WHERE ip_hash = ? AND day = ?`, ipHash, day)
        .toArray();
      const cur = rows.length > 0 ? Number(rows[0].fetch_calls || 0) : 0;
      if (cur >= limit) {
        return Response.json({
          allowed: false,
          scope: "fetch_ip",
          limit,
          global_calls_today: g.calls,
          global_calls_remaining: Math.max(0, Number(body.globalLimit || 250) - g.calls),
        } satisfies QuotaCheckResponse);
      }
      sql.exec(
        `INSERT INTO ip_daily (ip_hash, day, generate_calls, fetch_calls) VALUES (?, ?, 0, 1)
         ON CONFLICT(ip_hash, day) DO UPDATE SET fetch_calls = fetch_calls + 1`,
        ipHash,
        day
      );
      return Response.json({
        allowed: true,
        global_calls_today: g.calls,
        global_calls_remaining: Math.max(0, Number(body.globalLimit || 250) - g.calls),
      } satisfies QuotaCheckResponse);
    }

    // Atomic check + increment for /v1/generate
    const userHash = body.userHash || "anon";
    const ipHash = body.ipHash || "anon";
    const buildId = body.buildId || `single_${Date.now().toString(36)}`;
    const userFreeBuilds = Math.max(1, Number(body.userFreeBuilds || 3));
    const maxCallsPerBuild = Math.max(1, Number(body.maxCallsPerBuild || 7));
    const globalLimit = Math.max(10, Number(body.globalLimit || 250));
    const ipDailyGenLimit = Math.max(10, Number(body.ipDailyGenerateLimit || 40));

    const g = getGlobalRow();
    if (body.isOwnerBypass) {
      return Response.json({
        allowed: true,
        remaining_free_builds: userFreeBuilds,
        global_calls_today: g.calls,
        global_calls_remaining: Math.max(0, globalLimit - g.calls),
      } satisfies QuotaCheckResponse);
    }

    const userRows = sql
      .exec(`SELECT build_id, calls FROM user_builds WHERE user_hash = ?`, userHash)
      .toArray();
    const buildMap = new Map<string, number>();
    for (const r of userRows) {
      buildMap.set(String(r.build_id), Number(r.calls || 0));
    }
    const existingBuildCalls = buildMap.get(buildId) || 0;
    const isNewBuild = !buildMap.has(buildId);
    const distinctBuildsUsed = buildMap.size;

    const ipRows = sql
      .exec(`SELECT generate_calls FROM ip_daily WHERE ip_hash = ? AND day = ?`, ipHash, day)
      .toArray();
    const ipGenCalls = ipRows.length > 0 ? Number(ipRows[0].generate_calls || 0) : 0;

    if (!body.isTestMode) {
      if (isNewBuild && distinctBuildsUsed >= userFreeBuilds) {
        return Response.json({
          allowed: false,
          scope: "user",
          limit: userFreeBuilds,
          remaining_free_builds: 0,
          global_calls_today: g.calls,
          global_calls_remaining: Math.max(0, globalLimit - g.calls),
        } satisfies QuotaCheckResponse);
      }
      if (!isNewBuild && existingBuildCalls >= maxCallsPerBuild) {
        return Response.json({
          allowed: false,
          scope: "build",
          limit: maxCallsPerBuild,
          remaining_free_builds: Math.max(0, userFreeBuilds - distinctBuildsUsed),
          global_calls_today: g.calls,
          global_calls_remaining: Math.max(0, globalLimit - g.calls),
        } satisfies QuotaCheckResponse);
      }
      if (ipGenCalls >= ipDailyGenLimit) {
        return Response.json({
          allowed: false,
          scope: "ip",
          limit: ipDailyGenLimit,
          remaining_free_builds: Math.max(0, userFreeBuilds - distinctBuildsUsed),
          global_calls_today: g.calls,
          global_calls_remaining: Math.max(0, globalLimit - g.calls),
        } satisfies QuotaCheckResponse);
      }
      if (g.calls >= globalLimit) {
        return Response.json({
          allowed: false,
          scope: "global",
          limit: globalLimit,
          remaining_free_builds: Math.max(0, userFreeBuilds - distinctBuildsUsed),
          global_calls_today: g.calls,
          global_calls_remaining: 0,
        } satisfies QuotaCheckResponse);
      }
    }

    // Atomic increment in single-threaded DO SQLite storage
    sql.exec(
      `INSERT INTO global_daily (day, calls) VALUES (?, 1)
       ON CONFLICT(day) DO UPDATE SET calls = calls + 1`,
      day
    );
    sql.exec(
      `INSERT INTO user_builds (user_hash, build_id, calls, updated_day) VALUES (?, ?, 1, ?)
       ON CONFLICT(user_hash, build_id) DO UPDATE SET calls = calls + 1, updated_day = excluded.updated_day`,
      userHash,
      buildId,
      day
    );
    sql.exec(
      `INSERT INTO ip_daily (ip_hash, day, generate_calls, fetch_calls) VALUES (?, ?, 1, 0)
       ON CONFLICT(ip_hash, day) DO UPDATE SET generate_calls = generate_calls + 1`,
      ipHash,
      day
    );

    const updatedDistinct = isNewBuild ? distinctBuildsUsed + 1 : distinctBuildsUsed;
    const newGlobalCalls = g.calls + 1;
    return Response.json({
      allowed: true,
      remaining_free_builds: Math.max(0, userFreeBuilds - updatedDistinct),
      global_calls_today: newGlobalCalls,
      global_calls_remaining: Math.max(0, globalLimit - newGlobalCalls),
    } satisfies QuotaCheckResponse);
  }
}
