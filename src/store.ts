// SQLite storage using Node's built-in node:sqlite (no native deps to install).
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ChatMessage } from "./llm/types.ts";

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS processed_events (
        event_id   TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id    TEXT NOT NULL,
        payload    TEXT NOT NULL,   -- JSON-encoded ChatMessage
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
      CREATE TABLE IF NOT EXISTS usage (
        day           TEXT NOT NULL,
        handle        TEXT NOT NULL,
        messages      INTEGER NOT NULL DEFAULT 0,
        input_tokens  INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, handle)
      );
    `);
  }

  /** Returns true the first time an event id is seen (Linq delivers at-least-once). */
  claimEvent(eventId: string): boolean {
    const r = this.db
      .prepare("INSERT OR IGNORE INTO processed_events (event_id, created_at) VALUES (?, ?)")
      .run(eventId, Date.now());
    return Number(r.changes) === 1;
  }

  append(chatId: string, message: ChatMessage): void {
    this.db
      .prepare("INSERT INTO messages (chat_id, payload, created_at) VALUES (?, ?, ?)")
      .run(chatId, JSON.stringify(message), Date.now());
  }

  /**
   * Last `limit` messages, trimmed so history never starts with an orphaned
   * tool result or a tool-calling assistant turn (both break the model APIs).
   */
  history(chatId: string, limit: number): ChatMessage[] {
    const rows = this.db
      .prepare("SELECT payload FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?")
      .all(chatId, limit) as { payload: string }[];
    const msgs = rows.reverse().map((r) => JSON.parse(r.payload) as ChatMessage);
    const firstUser = msgs.findIndex((m) => m.role === "user");
    return firstUser === -1 ? [] : msgs.slice(firstUser);
  }

  clear(chatId: string): void {
    this.db.prepare("DELETE FROM messages WHERE chat_id = ?").run(chatId);
  }

  messagesToday(day: string, handle: string): number {
    const row = this.db.prepare("SELECT messages FROM usage WHERE day = ? AND handle = ?").get(day, handle) as
      | { messages: number }
      | undefined;
    return row?.messages ?? 0;
  }

  usage(day: string, handle: string): { messages: number; inputTokens: number; outputTokens: number } {
    const row = this.db
      .prepare("SELECT messages, input_tokens, output_tokens FROM usage WHERE day = ? AND handle = ?")
      .get(day, handle) as { messages: number; input_tokens: number; output_tokens: number } | undefined;
    return { messages: row?.messages ?? 0, inputTokens: row?.input_tokens ?? 0, outputTokens: row?.output_tokens ?? 0 };
  }

  recordUsage(day: string, handle: string, inputTokens: number, outputTokens: number): void {
    this.db
      .prepare(
        `INSERT INTO usage (day, handle, messages, input_tokens, output_tokens) VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(day, handle) DO UPDATE SET
           messages = messages + 1,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens`,
      )
      .run(day, handle, inputTokens, outputTokens);
  }
}
