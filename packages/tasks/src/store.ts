import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Task, TaskStatus } from "@jarvis/core";

interface TaskRow {
  data: string;
}

/**
 * Local-first task persistence (PLAN.md §39/§40). Stores the full Task as a JSON
 * blob with a few indexed columns for querying — a relational schema per field
 * (separate tool_call/artifact/log tables) is unwarranted complexity while tasks
 * are read/written as whole objects, not queried field-by-field.
 */
export class TaskStore {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        parent_task_id TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);
    `);
  }

  save(task: Task): void {
    this.db
      .prepare(
        `INSERT INTO tasks (id, parent_task_id, status, created_at, updated_at, data)
         VALUES (@id, @parentTaskId, @status, @createdAt, @updatedAt, @data)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           updated_at = excluded.updated_at,
           data = excluded.data`,
      )
      .run({
        id: task.id,
        parentTaskId: task.parentTaskId ?? null,
        status: task.status,
        createdAt: task.createdAt,
        updatedAt: new Date().toISOString(),
        data: JSON.stringify(task),
      });
  }

  get(id: string): Task | undefined {
    const row = this.db.prepare(`SELECT data FROM tasks WHERE id = ?`).get(id) as TaskRow | undefined;
    return row ? (JSON.parse(row.data) as Task) : undefined;
  }

  list(options?: { status?: TaskStatus; limit?: number }): Task[] {
    let query = `SELECT data FROM tasks`;
    const params: unknown[] = [];
    if (options?.status) {
      query += ` WHERE status = ?`;
      params.push(options.status);
    }
    query += ` ORDER BY created_at DESC`;
    if (options?.limit) {
      query += ` LIMIT ?`;
      params.push(options.limit);
    }
    const rows = this.db.prepare(query).all(...params) as TaskRow[];
    return rows.map((row) => JSON.parse(row.data) as Task);
  }

  close(): void {
    this.db.close();
  }
}
