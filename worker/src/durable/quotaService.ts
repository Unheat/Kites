/**
 * Durable Quota and Atomic Reservation Service
 *
 * Enforces 100 successful translations per rolling 24 hours and a separate 250 attempts durable limit.
 * Pool-wide admissions are capped just under the Workers Free request ceiling: 100,000 Worker requests
 * and 100,000 Durable Object RPCs per day are shared with quota polls and health probes, so 99,000
 * admissions leaves roughly 1,000 for them. Writes track successes rather than admissions: a committed
 * success writes one row (user quota plus its attempt snapshot), the global attempt counter is flushed
 * once per 256 admissions, and per-user attempts are flushed every 24 or on commit. Even at 99,000
 * admissions the all-success case stays under the 100,000 daily row-write allowance; any failure or
 * index row only adds headroom, and a rows-written error means the cap must come down.
 * Duration cannot bind for a single object: 24 h × 128 MB = 11,059 GB-s < 13,000 GB-s.
 * Uses storage.transactionSync for atomic commits, UUID token identity, and rollback-safe cache cloning.
 */

import { TranslationQuotaInfo, UserQuotaRecord } from '../types';
import {
  DurableSqlStore,
  initQuotaDatabase,
  loadDailyAttempts,
  queryUserRecord,
  persistUserQuota,
  flushGlobalAttempts,
} from './quotaStore';
import { nextUtcMidnightMs } from '../shared/time';

export const USER_WINDOW_DURATION_MS = 24 * 60 * 60 * 1000;
export const MAX_USER_QUOTA = 100;
export const MAX_USER_DAILY_ATTEMPTS = 250;
export const CONSERVATIVE_GLOBAL_DAILY_CAP = 99_000;
/** Admissions per global-counter row write. Bounds cap overshoot after an eviction to 255. */
export const GLOBAL_ATTEMPT_FLUSH_EVERY = 256;
/** Failed attempts per user-row write. A successful commit always flushes the row. */
export const USER_ATTEMPT_FLUSH_EVERY = 24;
const MAX_CACHE_ENTRIES = 5000;

export interface ReservationToken {
  id: string;
  userHash: string;
  windowStart: number;
  dayKey: string;
  createdAt: number;
}

export interface QuotaReservationResult {
  allowed: boolean;
  statusCode?: number;
  errorCode?: string;
  errorMessage?: string;
  quota: TranslationQuotaInfo;
  token?: ReservationToken;
}

export class QuotaAccountingService {
  private userQuotaCache = new Map<string, UserQuotaRecord>();
  private activeReservations = new Map<string, ReservationToken>();
  private userReservationCounts = new Map<string, number>();
  private globalDailyAttempts = 0;
  private currentUtcDay = new Date().toISOString().slice(0, 10);
  /** Admissions not yet added to global_daily_counts. Lost on eviction, bounded by the flush size. */
  private pendingGlobalAttempts = 0;
  /** Attempts per user not yet persisted. Always flushed by a successful commit. */
  private pendingUserAttempts = new Map<string, number>();

  /** Initializes database tables and schema migrations. */
  initSchema(store: DurableSqlStore): void {
    initQuotaDatabase(store.sql);
  }

  /**
   * Preloads the persisted global attempt count for the current (or supplied) UTC day.
   *
   * @param store - Durable SQL store.
   * @param now - Clock used for the day key; tests use a fixed timestamp.
   */
  loadPersistedState(store: DurableSqlStore, now = Date.now()): void {
    this.currentUtcDay = new Date(now).toISOString().slice(0, 10);
    this.globalDailyAttempts = loadDailyAttempts(store.sql, this.currentUtcDay);
    this.pendingGlobalAttempts = 0;
    this.pendingUserAttempts.clear();
  }

  /**
   * Rotates the UTC day, flushing pending global admissions to the previous day first so the
   * persisted counter and the in-memory decision never disagree about which day they belong to.
   *
   * @param store - Durable SQL store.
   * @param now - Clock used for the day key.
   */
  private checkAndRotateDay(store: DurableSqlStore, now = Date.now()): void {
    const today = new Date(now).toISOString().slice(0, 10);
    if (today !== this.currentUtcDay) {
      if (this.pendingGlobalAttempts > 0) {
        const delta = this.pendingGlobalAttempts;
        store.transactionSync(() => flushGlobalAttempts(store.sql, this.currentUtcDay, delta));
        this.pendingGlobalAttempts = 0;
      }
      this.currentUtcDay = today;
      this.globalDailyAttempts = 0;
    }
  }

  private setCachedRecord(userHash: string, record: UserQuotaRecord): void {
    if (this.userQuotaCache.size >= MAX_CACHE_ENTRIES) {
      // Prefer evicting a user with nothing pending, so an eviction cannot silently drop attempts.
      let victim: string | undefined;
      for (const key of this.userQuotaCache.keys()) {
        if ((this.pendingUserAttempts.get(key) ?? 0) === 0) {
          victim = key;
          break;
        }
      }
      const firstKey = victim ?? this.userQuotaCache.keys().next().value;
      if (firstKey) this.userQuotaCache.delete(firstKey);
    }
    this.userQuotaCache.set(userHash, record);
  }

  private getUserRecord(userHash: string, store: DurableSqlStore): UserQuotaRecord | null {
    const cached = this.userQuotaCache.get(userHash);
    if (cached) return cached;
    const record = queryUserRecord(store.sql, userHash);
    if (record) {
      const pending = this.pendingUserAttempts.get(userHash) ?? 0;
      if (pending > 0) record.attemptCount += pending;
      this.setCachedRecord(userHash, record);
      return record;
    }
    if (this.pendingUserAttempts.has(userHash)) this.pendingUserAttempts.delete(userHash);
    return null;
  }

  /** Read-only query for user quota with active reservations subtracted. */
  getQuota(userHash: string, store: DurableSqlStore, now = Date.now()): TranslationQuotaInfo {
    this.checkAndRotateDay(store, now);
    const record = this.getUserRecord(userHash, store);
    const inFlight = this.userReservationCounts.get(userHash) || 0;

    if (!record || now >= record.windowStart + USER_WINDOW_DURATION_MS) {
      return {
        remaining: Math.max(0, MAX_USER_QUOTA - inFlight),
        limit: MAX_USER_QUOTA,
        resetsAt: now + USER_WINDOW_DURATION_MS,
      };
    }

    return {
      remaining: Math.max(0, MAX_USER_QUOTA - record.usedCount - inFlight),
      limit: MAX_USER_QUOTA,
      resetsAt: record.windowStart + USER_WINDOW_DURATION_MS,
    };
  }

  /**
   * Atomically reserves a quota ticket. Attempt counts and the global admission count live in memory
   * and are flushed in bounded batches; a successful commit always writes the user row.
   *
   * @param userHash - Stable per-Google-account hash.
   * @param store - Durable SQL store.
   * @param now - Clock used for the rolling window and UTC day key.
   * @returns Admission decision, quota snapshot, and a settlement token when allowed.
   */
  reserveQuota(userHash: string, store: DurableSqlStore, now = Date.now()): QuotaReservationResult {
    this.checkAndRotateDay(store, now);

    if (this.globalDailyAttempts >= CONSERVATIVE_GLOBAL_DAILY_CAP) {
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'global_daily_exhausted',
        errorMessage: 'Global translation pool daily quota exhausted. Resets at 00:00 UTC.',
        quota: { remaining: 0, limit: MAX_USER_QUOTA, resetsAt: nextUtcMidnightMs(now) },
      };
    }

    const existingRecord = this.getUserRecord(userHash, store);
    let windowStart = now;
    let usedCount = 0;
    let attemptCount = 0;

    if (existingRecord && now < existingRecord.windowStart + USER_WINDOW_DURATION_MS) {
      windowStart = existingRecord.windowStart;
      usedCount = existingRecord.usedCount;
      attemptCount = existingRecord.attemptCount;
    } else if (existingRecord) {
      // Expired window: attempts from the old window are irrelevant to the new one.
      this.pendingUserAttempts.delete(userHash);
    }

    const currentReservations = this.userReservationCounts.get(userHash) || 0;

    if (attemptCount >= MAX_USER_DAILY_ATTEMPTS) {
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'attempt_limit_exceeded',
        errorMessage: `User daily translation attempt limit reached (${MAX_USER_DAILY_ATTEMPTS}/day). Resets at ${new Date(windowStart + USER_WINDOW_DURATION_MS).toISOString()}`,
        quota: { remaining: 0, limit: MAX_USER_QUOTA, resetsAt: windowStart + USER_WINDOW_DURATION_MS },
      };
    }

    if (usedCount + currentReservations >= MAX_USER_QUOTA) {
      return {
        allowed: false,
        statusCode: 429,
        errorCode: 'quota_exhausted',
        errorMessage: `User 24-hour quota exceeded (100/day limit). Resets at ${new Date(windowStart + USER_WINDOW_DURATION_MS).toISOString()}`,
        quota: { remaining: 0, limit: MAX_USER_QUOTA, resetsAt: windowStart + USER_WINDOW_DURATION_MS },
      };
    }

    const clonedRecord: UserQuotaRecord = {
      windowStart,
      usedCount,
      attemptCount: attemptCount + 1,
    };

    const nextPendingGlobal = this.pendingGlobalAttempts + 1;
    const nextPendingUser = (this.pendingUserAttempts.get(userHash) ?? 0) + 1;
    const shouldFlushGlobal = nextPendingGlobal >= GLOBAL_ATTEMPT_FLUSH_EVERY;
    const shouldFlushUser = nextPendingUser >= USER_ATTEMPT_FLUSH_EVERY;

    if (shouldFlushGlobal || shouldFlushUser) {
      // Persist before mutating memory so a failed write leaves the in-memory counters untouched.
      store.transactionSync(() => {
        if (shouldFlushGlobal) flushGlobalAttempts(store.sql, this.currentUtcDay, nextPendingGlobal);
        if (shouldFlushUser) persistUserQuota(store.sql, userHash, clonedRecord);
      });
    }

    this.pendingGlobalAttempts = shouldFlushGlobal ? 0 : nextPendingGlobal;
    if (shouldFlushUser) this.pendingUserAttempts.delete(userHash);
    else this.pendingUserAttempts.set(userHash, nextPendingUser);

    this.globalDailyAttempts += 1;
    this.setCachedRecord(userHash, clonedRecord);
    this.userReservationCounts.set(userHash, currentReservations + 1);

    const token: ReservationToken = {
      id: crypto.randomUUID(),
      userHash,
      windowStart,
      dayKey: this.currentUtcDay,
      createdAt: now,
    };
    this.activeReservations.set(token.id, token);

    return {
      allowed: true,
      token,
      quota: {
        remaining: Math.max(0, MAX_USER_QUOTA - usedCount - (currentReservations + 1)),
        limit: MAX_USER_QUOTA,
        resetsAt: windowStart + USER_WINDOW_DURATION_MS,
      },
    };
  }

  /**
   * Commits a successful translation: one row write settles both the success count and the user's
   * pending attempt count. A stale token from an older window settles against the current record.
   *
   * @param token - Reservation returned by {@link reserveQuota}.
   * @param store - Durable SQL store.
   * @returns Updated quota snapshot.
   */
  commitSuccess(token: ReservationToken, store: DurableSqlStore): TranslationQuotaInfo {
    if (!this.activeReservations.has(token.id)) {
      throw new Error('Reservation token already settled or invalid');
    }

    const currentRecord = this.getUserRecord(token.userHash, store);
    if (!currentRecord) {
      throw new Error('User quota record not found for active reservation');
    }

    const isSameWindow = currentRecord.windowStart === token.windowStart;
    const nextUsedCount = isSameWindow ? currentRecord.usedCount + 1 : currentRecord.usedCount;

    const clonedRecord: UserQuotaRecord = {
      ...currentRecord,
      usedCount: nextUsedCount,
    };

    store.transactionSync(() => persistUserQuota(store.sql, token.userHash, clonedRecord));

    // Settle memory state
    this.pendingUserAttempts.delete(token.userHash);
    this.activeReservations.delete(token.id);
    const activeUserCount = this.userReservationCounts.get(token.userHash) || 1;
    this.userReservationCounts.set(token.userHash, Math.max(0, activeUserCount - 1));
    this.setCachedRecord(token.userHash, clonedRecord);

    const remainingReservations = this.userReservationCounts.get(token.userHash) || 0;
    return {
      remaining: Math.max(0, MAX_USER_QUOTA - nextUsedCount - remainingReservations),
      limit: MAX_USER_QUOTA,
      // If another reservation rolled the window while this inference was in flight, report the
      // current window's reset rather than a timestamp in the past. Accounting is unchanged.
      resetsAt: currentRecord.windowStart + USER_WINDOW_DURATION_MS,
    };
  }

  /** Releases an in-flight reservation on failure without consuming from success quota. */
  releaseReservation(token: ReservationToken): void {
    if (!this.activeReservations.has(token.id)) {
      return; // Exact-once release
    }
    this.activeReservations.delete(token.id);

    const activeUserCount = this.userReservationCounts.get(token.userHash) || 1;
    this.userReservationCounts.set(token.userHash, Math.max(0, activeUserCount - 1));
  }
}
