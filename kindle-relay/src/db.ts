import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
  D1ResultLike,
  MockDeliveryRecord,
  MockDeliverySummary,
  SubscriberRow,
} from "./types.js";

interface RateLimitRow {
  bucket_key: string;
  count: number;
  window_start_ms: number;
}

/**
 * Pure TypeScript in-memory Cloudflare D1 shim used by `npm run dev:local`
 * and Vitest so D1RelayStore executes the exact same SQL queries locally
 * with zero Cloudflare account or native SQLite dependencies.
 */
export class MemoryD1Database implements D1DatabaseLike {
  private subscribers = new Map<string, SubscriberRow>();
  private rateLimits = new Map<string, RateLimitRow>();
  private mockDeliveries = new Map<string, MockDeliveryRecord>();

  prepare(query: string): D1PreparedStatementLike {
    const normalized = query.replace(/\s+/g, " ").trim();
    const db = this;
    let bound: unknown[] = [];

    const stmt: D1PreparedStatementLike = {
      bind(...values: unknown[]) {
        bound = values;
        return stmt;
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const res = await db.execute<T>(normalized, bound);
        const row = res.results[0];
        if (!row) return null;
        if (colName) {
          return ((row as Record<string, unknown>)[colName] ?? null) as T | null;
        }
        return row;
      },
      async all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>> {
        return db.execute<T>(normalized, bound);
      },
      async run(): Promise<D1ResultLike> {
        return db.execute(normalized, bound);
      },
    };
    return stmt;
  }

  private async execute<T = Record<string, unknown>>(
    sql: string,
    params: unknown[]
  ): Promise<D1ResultLike<T>> {
    // 1. subscribers
    if (sql.startsWith("INSERT INTO subscribers ")) {
      const row: SubscriberRow = {
        id: String(params[0]),
        kindle_email: String(params[1]),
        owner_email: params[2] == null ? null : String(params[2]),
        timezone: String(params[3]),
        delivery_hour: Number(params[4]),
        blueprint_json: String(params[5]),
        verified: Number(params[6]),
        verify_code: String(params[7]),
        verify_attempts: Number(params[8]),
        manage_token: String(params[9]),
        unsubscribe_token: String(params[10]),
        last_sent_date: params[11] == null ? null : String(params[11]),
        last_sent_at: params[12] == null ? null : String(params[12]),
        send_count: Number(params[13]),
        last_error: params[14] == null ? null : String(params[14]),
        created_at: String(params[15]),
        updated_at: String(params[16]),
        verified_at: params[17] == null ? null : String(params[17]),
      };
      this.subscribers.set(row.id, row);
      return { results: [], success: true, meta: { changes: 1 } };
    }

    if (sql === "SELECT * FROM subscribers WHERE id = ?") {
      const found = this.subscribers.get(String(params[0]));
      return {
        results: found ? ([{ ...found }] as unknown as T[]) : [],
        success: true,
        meta: {},
      };
    }

    if (sql === "SELECT * FROM subscribers WHERE unsubscribe_token = ?") {
      const tok = String(params[0]);
      for (const row of this.subscribers.values()) {
        if (row.unsubscribe_token === tok) {
          return { results: [{ ...row }] as unknown as T[], success: true, meta: {} };
        }
      }
      return { results: [], success: true, meta: {} };
    }

    if (sql === "SELECT * FROM subscribers WHERE verified = 1") {
      const out = Array.from(this.subscribers.values())
        .filter((r) => r.verified === 1)
        .map((r) => ({ ...r }));
      return { results: out as unknown as T[], success: true, meta: {} };
    }

    if (sql === "UPDATE subscribers SET verified = 1, verified_at = ?, updated_at = ? WHERE id = ?") {
      const row = this.subscribers.get(String(params[2]));
      if (row) {
        row.verified = 1;
        row.verified_at = String(params[0]);
        row.updated_at = String(params[1]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (sql === "DELETE FROM subscribers WHERE kindle_email = ? AND id != ?") {
      const email = String(params[0]);
      const keepId = String(params[1]);
      let changes = 0;
      for (const [id, row] of this.subscribers.entries()) {
        if (row.kindle_email === email && id !== keepId) {
          this.subscribers.delete(id);
          changes += 1;
        }
      }
      return { results: [], success: true, meta: { changes } };
    }

    if (sql === "DELETE FROM subscribers WHERE kindle_email = ? AND verified = 0 AND id != ?") {
      const email = String(params[0]);
      const keepId = String(params[1]);
      let changes = 0;
      for (const [id, row] of this.subscribers.entries()) {
        if (row.kindle_email === email && row.verified === 0 && id !== keepId) {
          this.subscribers.delete(id);
          changes += 1;
        }
      }
      return { results: [], success: true, meta: { changes } };
    }

    if (sql === "UPDATE subscribers SET verify_attempts = verify_attempts + 1, updated_at = ? WHERE id = ?") {
      const row = this.subscribers.get(String(params[1]));
      if (row) {
        row.verify_attempts += 1;
        row.updated_at = String(params[0]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (
      sql ===
      "UPDATE subscribers SET blueprint_json = ?, delivery_hour = ?, timezone = ?, updated_at = ? WHERE id = ?"
    ) {
      const row = this.subscribers.get(String(params[4]));
      if (row) {
        row.blueprint_json = String(params[0]);
        row.delivery_hour = Number(params[1]);
        row.timezone = String(params[2]);
        row.updated_at = String(params[3]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (
      sql ===
      "UPDATE subscribers SET last_sent_date = ?, last_sent_at = ?, send_count = send_count + 1, last_error = NULL, updated_at = ? WHERE id = ?"
    ) {
      const row = this.subscribers.get(String(params[3]));
      if (row) {
        row.last_sent_date = String(params[0]);
        row.last_sent_at = String(params[1]);
        row.send_count += 1;
        row.last_error = null;
        row.updated_at = String(params[2]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (
      sql ===
      "UPDATE subscribers SET last_sent_at = ?, send_count = send_count + 1, last_error = NULL, updated_at = ? WHERE id = ?"
    ) {
      const row = this.subscribers.get(String(params[2]));
      if (row) {
        row.last_sent_at = String(params[0]);
        row.send_count += 1;
        row.last_error = null;
        row.updated_at = String(params[1]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (sql === "UPDATE subscribers SET last_error = ?, updated_at = ? WHERE id = ?") {
      const row = this.subscribers.get(String(params[2]));
      if (row) {
        row.last_error = String(params[0]);
        row.updated_at = String(params[1]);
      }
      return { results: [], success: true, meta: { changes: row ? 1 : 0 } };
    }

    if (sql === "DELETE FROM subscribers WHERE id = ?") {
      const deleted = this.subscribers.delete(String(params[0]));
      return { results: [], success: true, meta: { changes: deleted ? 1 : 0 } };
    }

    // 2. rate_limits
    if (sql === "SELECT bucket_key, count, window_start_ms FROM rate_limits WHERE bucket_key = ?") {
      const row = this.rateLimits.get(String(params[0]));
      return {
        results: row ? ([{ ...row }] as unknown as T[]) : [],
        success: true,
        meta: {},
      };
    }

    if (sql.startsWith("INSERT INTO rate_limits ")) {
      const row: RateLimitRow = {
        bucket_key: String(params[0]),
        count: Number(params[1]),
        window_start_ms: Number(params[2]),
      };
      this.rateLimits.set(row.bucket_key, row);
      return { results: [], success: true, meta: { changes: 1 } };
    }

    // 3. mock_deliveries
    if (sql.startsWith("INSERT INTO mock_deliveries ")) {
      const rec: MockDeliveryRecord = {
        id: String(params[0]),
        subscriber_id: String(params[1]),
        to: String(params[2]),
        subject: String(params[3]),
        filename: String(params[4]),
        epub_bytes: Number(params[5]),
        epub_base64: String(params[6]),
        verify_code: params[7] == null ? null : String(params[7]),
        sent_at: String(params[8]),
      };
      this.mockDeliveries.set(rec.id, rec);
      return { results: [], success: true, meta: { changes: 1 } };
    }

    if (
      sql ===
      "SELECT id, to_email, subject, filename, epub_bytes, verify_code, sent_at FROM mock_deliveries WHERE subscriber_id = ? ORDER BY sent_at DESC LIMIT ?"
    ) {
      const subId = String(params[0]);
      const limit = Number(params[1]);
      const rows = Array.from(this.mockDeliveries.values())
        .filter((d) => d.subscriber_id === subId)
        .sort((a, b) => b.sent_at.localeCompare(a.sent_at))
        .slice(0, limit)
        .map((d) => ({
          id: d.id,
          to_email: d.to,
          subject: d.subject,
          filename: d.filename,
          epub_bytes: d.epub_bytes,
          verify_code: d.verify_code,
          sent_at: d.sent_at,
        }));
      return { results: rows as unknown as T[], success: true, meta: {} };
    }

    if (
      sql ===
      "SELECT id, to_email, subject, filename, epub_bytes, verify_code, sent_at FROM mock_deliveries ORDER BY sent_at DESC LIMIT ?"
    ) {
      const limit = Number(params[0]);
      const rows = Array.from(this.mockDeliveries.values())
        .sort((a, b) => b.sent_at.localeCompare(a.sent_at))
        .slice(0, limit)
        .map((d) => ({
          id: d.id,
          to_email: d.to,
          subject: d.subject,
          filename: d.filename,
          epub_bytes: d.epub_bytes,
          verify_code: d.verify_code,
          sent_at: d.sent_at,
        }));
      return { results: rows as unknown as T[], success: true, meta: {} };
    }

    if (
      sql ===
      "SELECT id, subscriber_id, to_email, subject, filename, epub_bytes, epub_base64, verify_code, sent_at FROM mock_deliveries WHERE id = ?"
    ) {
      const rec = this.mockDeliveries.get(String(params[0]));
      if (!rec) return { results: [], success: true, meta: {} };
      return {
        results: [
          {
            id: rec.id,
            subscriber_id: rec.subscriber_id,
            to_email: rec.to,
            subject: rec.subject,
            filename: rec.filename,
            epub_bytes: rec.epub_bytes,
            epub_base64: rec.epub_base64,
            verify_code: rec.verify_code,
            sent_at: rec.sent_at,
          },
        ] as unknown as T[],
        success: true,
        meta: {},
      };
    }

    if (
      sql ===
      "DELETE FROM mock_deliveries WHERE id NOT IN (SELECT id FROM mock_deliveries ORDER BY sent_at DESC LIMIT ?)"
    ) {
      const keep = Number(params[0]);
      const sorted = Array.from(this.mockDeliveries.values()).sort((a, b) =>
        b.sent_at.localeCompare(a.sent_at)
      );
      const keepIds = new Set(sorted.slice(0, keep).map((d) => d.id));
      let changes = 0;
      for (const id of this.mockDeliveries.keys()) {
        if (!keepIds.has(id)) {
          this.mockDeliveries.delete(id);
          changes += 1;
        }
      }
      return { results: [], success: true, meta: { changes } };
    }

    throw new Error(`MemoryD1Database: unsupported SQL statement: ${sql}`);
  }
}

export class D1RelayStore {
  constructor(private readonly db: D1DatabaseLike) {}

  async createSubscriber(row: SubscriberRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO subscribers (
          id, kindle_email, owner_email, timezone, delivery_hour, blueprint_json,
          verified, verify_code, verify_attempts, manage_token, unsubscribe_token,
          last_sent_date, last_sent_at, send_count, last_error, created_at, updated_at, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        row.id,
        row.kindle_email,
        row.owner_email,
        row.timezone,
        row.delivery_hour,
        row.blueprint_json,
        row.verified,
        row.verify_code,
        row.verify_attempts,
        row.manage_token,
        row.unsubscribe_token,
        row.last_sent_date,
        row.last_sent_at,
        row.send_count,
        row.last_error,
        row.created_at,
        row.updated_at,
        row.verified_at
      )
      .run();

    // Clean up older unverified attempts for the same Kindle address without disrupting an active verified subscription
    await this.db
      .prepare("DELETE FROM subscribers WHERE kindle_email = ? AND verified = 0 AND id != ?")
      .bind(row.kindle_email, row.id)
      .run();
  }

  async getSubscriberById(id: string): Promise<SubscriberRow | null> {
    return this.db
      .prepare("SELECT * FROM subscribers WHERE id = ?")
      .bind(id)
      .first<SubscriberRow>();
  }

  async getSubscriberByUnsubscribeToken(token: string): Promise<SubscriberRow | null> {
    return this.db
      .prepare("SELECT * FROM subscribers WHERE unsubscribe_token = ?")
      .bind(token)
      .first<SubscriberRow>();
  }

  async listVerifiedSubscribers(): Promise<SubscriberRow[]> {
    const res = await this.db
      .prepare("SELECT * FROM subscribers WHERE verified = 1")
      .all<SubscriberRow>();
    return res.results || [];
  }

  async markSubscriberVerified(id: string, kindleEmail: string, nowIso: string): Promise<void> {
    await this.db
      .prepare("UPDATE subscribers SET verified = 1, verified_at = ?, updated_at = ? WHERE id = ?")
      .bind(nowIso, nowIso, id)
      .run();

    // Atomically supersede any older subscription for the same Kindle address to prevent double daily sends
    await this.db
      .prepare("DELETE FROM subscribers WHERE kindle_email = ? AND id != ?")
      .bind(kindleEmail, id)
      .run();
  }

  async incrementVerifyAttempts(id: string, nowIso: string): Promise<void> {
    await this.db
      .prepare("UPDATE subscribers SET verify_attempts = verify_attempts + 1, updated_at = ? WHERE id = ?")
      .bind(nowIso, id)
      .run();
  }

  async updateSubscriberSettings(
    id: string,
    blueprintJson: string,
    deliveryHour: number,
    timezone: string,
    nowIso: string
  ): Promise<void> {
    await this.db
      .prepare(
        "UPDATE subscribers SET blueprint_json = ?, delivery_hour = ?, timezone = ?, updated_at = ? WHERE id = ?"
      )
      .bind(blueprintJson, deliveryHour, timezone, nowIso, id)
      .run();
  }

  async recordScheduledDelivery(id: string, localDate: string, nowIso: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE subscribers SET last_sent_date = ?, last_sent_at = ?, send_count = send_count + 1, last_error = NULL, updated_at = ? WHERE id = ?"
      )
      .bind(localDate, nowIso, nowIso, id)
      .run();
  }

  async recordImmediateDelivery(id: string, nowIso: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE subscribers SET last_sent_at = ?, send_count = send_count + 1, last_error = NULL, updated_at = ? WHERE id = ?"
      )
      .bind(nowIso, nowIso, id)
      .run();
  }

  async recordDeliveryError(id: string, errorMessage: string, nowIso: string): Promise<void> {
    await this.db
      .prepare("UPDATE subscribers SET last_error = ?, updated_at = ? WHERE id = ?")
      .bind(errorMessage.slice(0, 500), nowIso, id)
      .run();
  }

  async deleteSubscriber(id: string): Promise<boolean> {
    const res = await this.db
      .prepare("DELETE FROM subscribers WHERE id = ?")
      .bind(id)
      .run();
    const changes = Number((res.meta as { changes?: number } | undefined)?.changes ?? 0);
    return changes > 0;
  }

  async consumeRateLimit(
    bucketKey: string,
    limit: number,
    windowMs: number,
    nowMs = Date.now()
  ): Promise<{ allowed: boolean; remaining: number; resetAtMs: number }> {
    const existing = await this.db
      .prepare("SELECT bucket_key, count, window_start_ms FROM rate_limits WHERE bucket_key = ?")
      .bind(bucketKey)
      .first<RateLimitRow>();

    if (!existing || nowMs - existing.window_start_ms >= windowMs) {
      await this.db
        .prepare(
          `INSERT INTO rate_limits (bucket_key, count, window_start_ms)
           VALUES (?, ?, ?)
           ON CONFLICT(bucket_key) DO UPDATE SET count = excluded.count, window_start_ms = excluded.window_start_ms`
        )
        .bind(bucketKey, 1, nowMs)
        .run();
      return { allowed: true, remaining: Math.max(0, limit - 1), resetAtMs: nowMs + windowMs };
    }

    if (existing.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: existing.window_start_ms + windowMs,
      };
    }

    const nextCount = existing.count + 1;
    await this.db
      .prepare(
        `INSERT INTO rate_limits (bucket_key, count, window_start_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = excluded.count, window_start_ms = excluded.window_start_ms`
      )
      .bind(bucketKey, nextCount, existing.window_start_ms)
      .run();
    return {
      allowed: true,
      remaining: Math.max(0, limit - nextCount),
      resetAtMs: existing.window_start_ms + windowMs,
    };
  }

  async saveMockDelivery(record: MockDeliveryRecord, maxRetained = 50): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO mock_deliveries (
          id, subscriber_id, to_email, subject, filename, epub_bytes, epub_base64, verify_code, sent_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        record.id,
        record.subscriber_id,
        record.to,
        record.subject,
        record.filename,
        record.epub_bytes,
        record.epub_base64,
        record.verify_code,
        record.sent_at
      )
      .run();

    await this.db
      .prepare(
        "DELETE FROM mock_deliveries WHERE id NOT IN (SELECT id FROM mock_deliveries ORDER BY sent_at DESC LIMIT ?)"
      )
      .bind(maxRetained)
      .run();
  }

  async listMockDeliveries(subscriberId?: string, limit = 25): Promise<MockDeliverySummary[]> {
    type RawRow = {
      id: string;
      to_email: string;
      subject: string;
      filename: string;
      epub_bytes: number;
      verify_code: string | null;
      sent_at: string;
    };
    const res = subscriberId
      ? await this.db
          .prepare(
            "SELECT id, to_email, subject, filename, epub_bytes, verify_code, sent_at FROM mock_deliveries WHERE subscriber_id = ? ORDER BY sent_at DESC LIMIT ?"
          )
          .bind(subscriberId, limit)
          .all<RawRow>()
      : await this.db
          .prepare(
            "SELECT id, to_email, subject, filename, epub_bytes, verify_code, sent_at FROM mock_deliveries ORDER BY sent_at DESC LIMIT ?"
          )
          .bind(limit)
          .all<RawRow>();

    return (res.results || []).map((r) => ({
      id: r.id,
      to: r.to_email,
      subject: r.subject,
      filename: r.filename,
      epub_bytes: Number(r.epub_bytes),
      verify_code: r.verify_code ?? null,
      sent_at: r.sent_at,
    }));
  }

  async getMockDeliveryById(id: string): Promise<MockDeliveryRecord | null> {
    type RawRow = {
      id: string;
      subscriber_id: string;
      to_email: string;
      subject: string;
      filename: string;
      epub_bytes: number;
      epub_base64: string;
      verify_code: string | null;
      sent_at: string;
    };
    const r = await this.db
      .prepare(
        "SELECT id, subscriber_id, to_email, subject, filename, epub_bytes, epub_base64, verify_code, sent_at FROM mock_deliveries WHERE id = ?"
      )
      .bind(id)
      .first<RawRow>();
    if (!r) return null;
    return {
      id: r.id,
      subscriber_id: r.subscriber_id,
      to: r.to_email,
      subject: r.subject,
      filename: r.filename,
      epub_bytes: Number(r.epub_bytes),
      epub_base64: r.epub_base64,
      verify_code: r.verify_code ?? null,
      sent_at: r.sent_at,
    };
  }
}
