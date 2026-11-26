import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { demoDriver } from "./agent/demoDriver";
import { Engine, type Notifier } from "./agent/engine";
import { liveDriver } from "./agent/liveDriver";
import { SCENARIO } from "./scenario";
import { SampleShop } from "./shop";
import { MemoryOpsStore } from "./store";
import type { SampleStore } from "./types";

/**
 * Replays SCENARIO through the engine on the sample store, approves one queued action and rejects one,
 * and writes docs/simulation-<mode>.json. Demo mode without ANTHROPIC_API_KEY, Claude with it.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(readFileSync(join(root, "data", "sample-store.json"), "utf8")) as SampleStore;
const shop = new SampleShop(data);
const store = new MemoryOpsStore();
const alerts: { channel: string; message: string; eventId: string }[] = [];
const notifier: Notifier = { alert: (channel, message, eventId) => void alerts.push({ channel, message, eventId }) };
let tick = Date.parse(`${data.shop.today}T09:00:00Z`);
let n = 0;
const live = !!process.env.ANTHROPIC_API_KEY;
const engine = new Engine(shop, store, notifier, live ? liveDriver() : demoDriver, () => new Date((tick += 60_000)), () => String(++n).padStart(3, "0"));

const results = [];
for (const { event, label } of SCENARIO) {
  if (event.topic === "inventory_levels/update") shop.setInventory(event.variantId, event.available);
  const r = await engine.handle(event);
  results.push({ label, ...r });
  console.log(`\n▸ ${label}  [${event.id}]`);
  console.log(`  ${r.duplicate ? "duplicate" : r.usedAgent ? "agent" : "rules only"} — ${r.summary}`);
  for (const a of r.actions) console.log(`    ${a.outcome.padEnd(8)} ${a.action}: ${a.detail}`);
}

const pending = store.listApprovals("pending");
const hold = pending.find((a) => a.action === "hold_fulfillment");
const reorder = pending.find((a) => a.action === "draft_reorder");
if (hold) await engine.decide(hold.id, true, "Hà (ops lead)");
if (reorder) await engine.decide(reorder.id, false, "Hà (ops lead)");
console.log(`\nApprovals: ${store.listApprovals().map((a) => `${a.id} ${a.action} → ${a.status}`).join("; ")}`);
console.log(`Holds placed: ${shop.holds.map((h) => h.order).join(", ") || "none"}`);

const out = { mode: live ? "live" : "demo", ranAt: new Date().toISOString(), results, approvals: store.listApprovals(), alerts, audit: store.auditLog() };
writeFileSync(join(root, "docs", `simulation-${out.mode}.json`), JSON.stringify(out, null, 2));
console.log(`\nWrote docs/simulation-${out.mode}.json`);
