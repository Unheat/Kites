import { DatabaseSync } from 'node:sqlite';
import { DurableSqlStore } from '../../src/durable/quotaStore';
import { RealSqlStorage } from './sqliteStore';

const SQLITE_LOCKED_MESSAGE = 'database table is locked: SQLITE_LOCKED';

/**
 * Minimal stand-in for workerd's `SqlStorageCursor` that preserves its statement-lock semantics.
 *
 * Rows are materialized up front by the backing SQLite adapter, but the cursor only releases the
 * statement once it is drained (`toArray()` or iteration observing `done`). A `for...of` loop that
 * returns or breaks early leaves the cursor open, so the next `exec` on the store throws
 * SQLITE_LOCKED, matching the Durable Object failure mode.
 */
export class WorkerdSqlCursor implements Iterable<any> {
  private index = 0;
  private drained: boolean;

  /**
   * @param rows - Rows returned by the backing SQLite statement.
   */
  constructor(private readonly rows: any[]) {
    // Statements with no rows reach SQLITE_DONE before the cursor is handed back.
    this.drained = rows.length === 0;
  }

  /** Reports whether the statement has been fully consumed. */
  isDrained(): boolean {
    return this.drained;
  }

  /**
   * Iterates the remaining rows. The cursor is only marked drained when the iterator observes
   * `done`, so early loop exits leave it active.
   *
   * @returns An iterator over the remaining rows.
   */
  [Symbol.iterator](): Iterator<any> {
    return {
      next: (): IteratorResult<any> => {
        if (this.drained) return { value: undefined, done: true };
        if (this.index < this.rows.length) {
          return { value: this.rows[this.index++], done: false };
        }
        this.drained = true;
        return { value: undefined, done: true };
      },
    };
  }

  /**
   * Materializes all remaining rows and releases the cursor, like workerd's `toArray()`.
   *
   * @returns Remaining rows.
   */
  toArray(): any[] {
    if (this.drained) return [];
    const remaining = this.rows.slice(this.index);
    this.index = this.rows.length;
    this.drained = true;
    return remaining;
  }
}

/**
 * Durable SQL store wrapping {@link RealSqlStorage} with workerd cursor locking.
 *
 * Every `sql.exec` returns a {@link WorkerdSqlCursor}; running another statement while a previous
 * cursor still holds unconsumed rows throws `SQLITE_LOCKED`.
 */
export class WorkerdSqlStorage implements DurableSqlStore {
  public readonly db: DatabaseSync;
  public readonly sql: {
    exec: (query: string, ...params: any[]) => WorkerdSqlCursor;
  };
  private readonly inner: RealSqlStorage;
  private activeCursor: WorkerdSqlCursor | null = null;

  /**
   * @param inner - Backing SQLite adapter; defaults to a fresh in-memory database.
   */
  constructor(inner: RealSqlStorage = new RealSqlStorage()) {
    this.inner = inner;
    this.db = inner.db;
    this.sql = {
      exec: (query: string, ...params: any[]) => this.exec(query, ...params),
    };
  }

  /**
   * Executes one statement and returns its cursor.
   *
   * @param query - SQL text.
   * @param params - Bound parameters.
   * @returns Cursor over the statement's rows.
   * @throws Error with SQLITE_LOCKED when a previously returned cursor was not drained.
   */
  exec(query: string, ...params: any[]): WorkerdSqlCursor {
    if (this.activeCursor && !this.activeCursor.isDrained()) {
      throw new Error(SQLITE_LOCKED_MESSAGE);
    }
    const cursor = new WorkerdSqlCursor(this.inner.exec(query, ...params));
    this.activeCursor = cursor;
    return cursor;
  }

  /**
   * Runs a callback inside a SQLite transaction on the backing database.
   *
   * @param cb - Work to run atomically.
   * @returns Callback result.
   */
  transactionSync<T>(cb: () => T): T {
    return this.inner.transactionSync(cb);
  }
}
