import { DatabaseSync } from 'node:sqlite';
import { DurableSqlStore } from '../../src/durable/quotaStore';

/**
 * Materialized cursor stand-in for workerd's `SqlStorageCursor`.
 *
 * Rows are already available, but consumers go through the cursor API (`toArray()`, iteration)
 * so the same quotaStore code paths run in unit tests as in a Durable Object.
 */
export class MaterializedSqlCursor implements Iterable<any> {
  /**
   * @param rows - Rows produced by the statement.
   */
  constructor(private readonly rows: any[]) {}

  /**
   * @returns A fresh iterator over the rows.
   */
  [Symbol.iterator](): Iterator<any> {
    return this.rows[Symbol.iterator]();
  }

  /**
   * @returns All rows produced by the statement.
   */
  toArray(): any[] {
    return [...this.rows];
  }
}

/**
 * Real SQLite storage adapter wrapping Node's in-memory DatabaseSync, matching the Cloudflare
 * Durable Object SQL interface (`sql.exec` and `transactionSync`).
 */
export class RealSqlStorage implements DurableSqlStore {
  public db: DatabaseSync;
  public sql: any;

  constructor(db?: DatabaseSync) {
    this.db = db || new DatabaseSync(':memory:');
    this.sql = {
      exec: (query: string, ...params: any[]) => new MaterializedSqlCursor(this.exec(query, ...params)),
    };
  }

  exec(query: string, ...params: any[]): any[] {
    const trimmed = query.trim();
    if (trimmed.toUpperCase().startsWith('SELECT') || trimmed.toUpperCase().startsWith('PRAGMA')) {
      const stmt = this.db.prepare(query);
      return stmt.all(...params) as any[];
    }
    if (params.length > 0) {
      const stmt = this.db.prepare(query);
      stmt.run(...params);
      return [];
    }
    this.db.exec(query);
    return [];
  }

  transactionSync<T>(cb: () => T): T {
    this.db.exec('BEGIN TRANSACTION;');
    try {
      const result = cb();
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }
}
