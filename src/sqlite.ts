import { DatabaseSync } from "node:sqlite";
import type { Approval, AuditEntry, OpsStore } from "./store";

/** OpsStore on Node's built-in SQLite (no native dependency). The audit table rejects UPDATE and DELETE. */
export class SqliteOpsStore implements OpsStore {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, topic TEXT NOT NULL, received_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals (id TEXT PRIMARY KEY, event_id TEXT, action TEXT, input TEXT, reason TEXT, status TEXT,
        created_at TEXT, decided_at TEXT, decided_by TEXT, result TEXT);
      CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, event_id TEXT, kind TEXT, action TEXT, detail TEXT);
      CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
    `);
  }
  claimEvent(eventId: string, topic: string) {
    const r = this.db.prepare("INSERT OR IGNORE INTO events (id, topic, received_at) VALUES (?, ?, ?)").run(eventId, topic, new Date().toISOString());
    return Number(r.changes) === 1;
  }
  addApproval(a: Approval) {
    this.db.prepare("INSERT INTO approvals VALUES (?,?,?,?,?,?,?,?,?,?)").run(a.id, a.eventId, a.action, JSON.stringify(a.input), a.reason, a.status, a.createdAt, a.decidedAt, a.decidedBy, a.result);
  }
  private row(r: Record<string, unknown> | undefined): Approval | null {
    if (!r) return null;
    return { id: String(r.id), eventId: String(r.event_id), action: String(r.action), input: JSON.parse(String(r.input)), reason: String(r.reason), status: r.status as Approval["status"], createdAt: String(r.created_at), decidedAt: (r.decided_at as string) ?? null, decidedBy: (r.decided_by as string) ?? null, result: (r.result as string) ?? null };
  }
  getApproval(id: string) {
    return this.row(this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Record<string, unknown> | undefined);
  }
  updateApproval(id: string, patch: Partial<Approval>) {
    const a = this.getApproval(id);
    if (!a) return;
    const n = { ...a, ...patch };
    this.db.prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?, result = ? WHERE id = ?").run(n.status, n.decidedAt, n.decidedBy, n.result, id);
  }
  listApprovals(status?: Approval["status"]) {
    const rows = (status ? this.db.prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at").all(status) : this.db.prepare("SELECT * FROM approvals ORDER BY created_at").all()) as Record<string, unknown>[];
    return rows.map((r) => this.row(r)!);
  }
  audit(e: AuditEntry) {
    this.db.prepare("INSERT INTO audit (at, event_id, kind, action, detail) VALUES (?,?,?,?,?)").run(e.at, e.eventId, e.kind, e.action ?? null, e.detail);
  }
  auditLog(eventId?: string) {
    const rows = (eventId ? this.db.prepare("SELECT * FROM audit WHERE event_id = ? ORDER BY seq").all(eventId) : this.db.prepare("SELECT * FROM audit ORDER BY seq").all()) as Record<string, unknown>[];
    return rows.map((r) => ({ at: String(r.at), eventId: String(r.event_id), kind: r.kind as AuditEntry["kind"], action: (r.action as string) ?? undefined, detail: String(r.detail) }));
  }
  alertsSince(isoTime: string) {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'post_team_alert' AND kind = 'auto_action' AND at >= ?").get(isoTime) as { n: number };
    return Number(r.n);
  }
}
