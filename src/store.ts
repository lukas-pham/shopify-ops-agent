/**
 * Persistence the engine needs: event dedupe, approval queue, audit log, alert rate limiting.
 * MemoryOpsStore runs in tests and the browser playground; SqliteOpsStore (src/sqlite.ts) in the server.
 */

export interface Approval {
  id: string;
  eventId: string;
  action: string;
  input: Record<string, unknown>;
  reason: string;
  status: "pending" | "approved" | "rejected" | "failed";
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  result: string | null;
}

export interface AuditEntry {
  at: string;
  eventId: string;
  kind: "event" | "auto_action" | "queued" | "rejected" | "approved" | "denied" | "agent_note" | "error";
  action?: string;
  detail: string;
}

export interface OpsStore {
  /** Returns false if the event was already seen (Shopify retries and duplicate deliveries). */
  claimEvent(eventId: string, topic: string): boolean;
  addApproval(a: Approval): void;
  getApproval(id: string): Approval | null;
  updateApproval(id: string, patch: Partial<Approval>): void;
  listApprovals(status?: Approval["status"]): Approval[];
  audit(e: AuditEntry): void;
  auditLog(eventId?: string): AuditEntry[];
  alertsSince(isoTime: string): number;
}

export class MemoryOpsStore implements OpsStore {
  private events = new Set<string>();
  private approvals = new Map<string, Approval>();
  private log: AuditEntry[] = [];

  claimEvent(eventId: string) {
    if (this.events.has(eventId)) return false;
    this.events.add(eventId);
    return true;
  }
  addApproval(a: Approval) {
    this.approvals.set(a.id, { ...a });
  }
  getApproval(id: string) {
    return this.approvals.get(id) ?? null;
  }
  updateApproval(id: string, patch: Partial<Approval>) {
    const a = this.approvals.get(id);
    if (a) this.approvals.set(id, { ...a, ...patch });
  }
  listApprovals(status?: Approval["status"]) {
    return [...this.approvals.values()].filter((a) => !status || a.status === status);
  }
  audit(e: AuditEntry) {
    this.log.push(e);
  }
  auditLog(eventId?: string) {
    return this.log.filter((e) => !eventId || e.eventId === eventId);
  }
  alertsSince(isoTime: string) {
    return this.log.filter((e) => e.action === "post_team_alert" && e.kind === "auto_action" && e.at >= isoTime).length;
  }
}
