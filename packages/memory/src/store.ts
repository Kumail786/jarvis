import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import type { MemoryRecord, MemoryType } from "./types.js";

interface MemoryRow {
  id: string;
  type: string;
  content: string;
  source: string;
  confidence: number;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  associations: string;
}

function rowToRecord(row: MemoryRow): MemoryRecord {
  return {
    id: row.id,
    type: row.type as MemoryType,
    content: row.content,
    source: row.source,
    confidence: row.confidence,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
    associations: JSON.parse(row.associations) as string[],
  };
}

export interface RecallOptions {
  query?: string;
  type?: MemoryType;
  limit?: number;
}

/**
 * MemoryStore (PLAN.md §26-27) — general-purpose, contextually-retrieved memory.
 * Deliberately not a vector DB: FTS5 keyword search is enough for "contextually
 * relevant" retrieval at this stage, and §9/§40 explicitly say not to reach for
 * heavier infrastructure until it's justified.
 */
export class MemoryStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        content TEXT NOT NULL,
        source TEXT NOT NULL,
        confidence REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT,
        associations TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_type ON memory(type);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, content);
    `);
  }

  remember(input: {
    type: MemoryType;
    content: string;
    source: string;
    confidence?: number;
    associations?: string[];
  }): MemoryRecord {
    const now = new Date().toISOString();
    const record: MemoryRecord = {
      id: randomUUID(),
      type: input.type,
      content: input.content,
      source: input.source,
      confidence: input.confidence ?? 0.8,
      createdAt: now,
      updatedAt: now,
      associations: input.associations ?? [],
    };
    this.db
      .prepare(
        `INSERT INTO memory (id, type, content, source, confidence, created_at, updated_at, last_used_at, associations)
         VALUES (@id, @type, @content, @source, @confidence, @createdAt, @updatedAt, NULL, @associations)`,
      )
      .run({ ...record, associations: JSON.stringify(record.associations) });
    this.db.prepare(`INSERT INTO memory_fts (id, content) VALUES (?, ?)`).run(record.id, record.content);
    return record;
  }

  recall(options: RecallOptions = {}): MemoryRecord[] {
    const limit = options.limit ?? 5;
    let rows: MemoryRow[];

    if (options.query?.trim()) {
      const ftsQuery = options.query
        .trim()
        .split(/\s+/)
        .map((term) => `"${term.replace(/"/g, '""')}"*`)
        .join(" OR ");
      const typeFilter = options.type ? "AND m.type = @type" : "";
      rows = this.db
        .prepare(
          `SELECT m.* FROM memory m
           JOIN memory_fts f ON f.id = m.id
           WHERE memory_fts MATCH @ftsQuery ${typeFilter}
           ORDER BY bm25(memory_fts) LIMIT @limit`,
        )
        .all({ ftsQuery, type: options.type ?? "", limit }) as MemoryRow[];
    } else {
      const typeFilter = options.type ? "WHERE type = @type" : "";
      rows = this.db
        .prepare(`SELECT * FROM memory ${typeFilter} ORDER BY updated_at DESC, rowid DESC LIMIT @limit`)
        .all({ type: options.type ?? "", limit }) as MemoryRow[];
    }

    const records = rows.map(rowToRecord);
    const now = new Date().toISOString();
    for (const record of records) {
      this.db.prepare(`UPDATE memory SET last_used_at = ? WHERE id = ?`).run(now, record.id);
      record.lastUsedAt = now;
    }
    return records;
  }

  forget(id: string): boolean {
    const result = this.db.prepare(`DELETE FROM memory WHERE id = ?`).run(id);
    this.db.prepare(`DELETE FROM memory_fts WHERE id = ?`).run(id);
    return result.changes > 0;
  }

  /**
   * Deletes everything, or everything of one type. Returns how many records went.
   *
   * The FTS index is a separate table, so both have to be cleared together — dropping
   * only `memory` would leave orphaned rows that still match a search and then resolve
   * to nothing on the join.
   */
  clear(type?: MemoryType): number {
    const clearAll = this.db.transaction((memoryType?: MemoryType) => {
      if (memoryType) {
        const ids = this.db.prepare(`SELECT id FROM memory WHERE type = ?`).all(memoryType) as Array<{ id: string }>;
        const removeFts = this.db.prepare(`DELETE FROM memory_fts WHERE id = ?`);
        for (const { id } of ids) removeFts.run(id);
        return this.db.prepare(`DELETE FROM memory WHERE type = ?`).run(memoryType).changes;
      }
      this.db.prepare(`DELETE FROM memory_fts`).run();
      return this.db.prepare(`DELETE FROM memory`).run().changes;
    });
    return clearAll(type);
  }

  count(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM memory`).get() as { n: number };
    return row.n;
  }

  close(): void {
    this.db.close();
  }
}
