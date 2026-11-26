/**
 * Browser build for the portfolio playground: the real engine, policy and demo driver over the sample store,
 * in memory. Build: npm run build:playground -> dist/ops-playground.js
 */
import { demoDriver } from "./agent/demoDriver";
import { Engine, type OpsEvent } from "./agent/engine";
import { ACTIONS, ALLOWED_TAGS } from "./policy";
import { SCENARIO } from "./scenario";
import { SampleShop } from "./shop";
import { MemoryOpsStore } from "./store";
import type { SampleStore } from "./types";

export function createOpsSim(data: SampleStore) {
  const shop = new SampleShop(data);
  const store = new MemoryOpsStore();
  const alerts: { channel: string; message: string; eventId: string }[] = [];
  const engine = new Engine(shop, store, { alert: (channel, message, eventId) => void alerts.push({ channel, message, eventId }) }, demoDriver);
  return {
    scenario: SCENARIO,
    policy: { actions: ACTIONS, allowedTags: ALLOWED_TAGS },
    async run(event: OpsEvent) {
      if (event.topic === "inventory_levels/update") shop.setInventory(event.variantId, event.available);
      return engine.handle(event);
    },
    decide: (id: string, approve: boolean) => engine.decide(id, approve, "you (playground)"),
    approvals: () => store.listApprovals(),
    audit: () => store.auditLog(),
    alerts: () => alerts.slice(),
    order: (name: string) => shop.order(name),
  };
}
