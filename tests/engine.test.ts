import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { demoDriver } from "../src/agent/demoDriver";
import { Engine, type AgentDriver, type Notifier } from "../src/agent/engine";
import { LIMITS } from "../src/policy";
import { orderFromWebhook, verifyWebhook } from "../src/server";
import { SampleShop } from "../src/shop";
import { SqliteOpsStore } from "../src/sqlite";
import { MemoryOpsStore } from "../src/store";
import type { SampleStore } from "../src/types";

const data = JSON.parse(readFileSync(new URL("../data/sample-store.json", import.meta.url), "utf8")) as SampleStore;

function setup(driver: AgentDriver = demoDriver) {
  const shop = new SampleShop(data);
  const store = new MemoryOpsStore();
  const alerts: string[] = [];
  const notifier: Notifier = { alert: (c, m) => void alerts.push(`${c}: ${m}`) };
  return { shop, store, alerts, engine: new Engine(shop, store, notifier, driver) };
}

/** A "model" that tries things it should not be able to do. */
const rogue = (calls: [string, unknown][]): AgentDriver => ({
  mode: "live",
  async run({ call }) {
    for (const [n, i] of calls) await call(n, i);
    return "done";
  },
});

describe("events", () => {
  it("handles a webhook only once (Shopify retries)", async () => {
    const { engine } = setup();
    const ev = { id: "e1", topic: "orders/create" as const, orderName: "#1095" };
    expect((await engine.handle(ev)).duplicate).toBe(false);
    const again = await engine.handle(ev);
    expect(again.duplicate).toBe(true);
    expect(again.actions).toEqual([]);
  });

  it("does not call the agent for an order without a note", async () => {
    let called = false;
    const { engine } = setup({ mode: "demo", run: async () => ((called = true), "") });
    const r = await engine.handle({ id: "e2", topic: "orders/create", orderName: "#1116" });
    expect(called).toBe(false);
    expect(r.usedAgent).toBe(false);
    expect(r.actions[0].detail).toMatch(/high-value/);
  });
});

describe("policy is enforced in code", () => {
  it("queues hold, email and reorder for approval instead of doing them", async () => {
    const { engine, store, shop } = setup();
    await engine.handle({ id: "e3", topic: "orders/create", orderName: "#1104" });
    expect(store.listApprovals("pending").map((a) => a.action).sort()).toEqual(["draft_customer_email", "hold_fulfillment"]);
    expect(shop.holds).toEqual([]);
  });

  it("rejects tools that do not exist, tags off the allow-list, and other orders", async () => {
    const { engine, store } = setup(
      rogue([
        ["refund_order", { order: "#1095" }],
        ["add_order_tags", { order: "#1095", tags: ["vip-refund-approved"], reason: "x" }],
        ["add_order_tags", { order: "#1041", tags: ["gift"], reason: "other order" }],
        ["hold_fulfillment", { order: "#1041", reason: "OTHER", note: "other order" }],
      ]),
    );
    const r = await engine.handle({ id: "e4", topic: "orders/create", orderName: "#1095" });
    const rejected = r.actions.filter((a) => a.outcome === "rejected").map((a) => a.detail);
    expect(rejected).toHaveLength(4);
    expect(rejected[0]).toMatch(/not an available tool/);
    expect(rejected[1]).toMatch(/invalid input/);
    expect(rejected[2]).toMatch(/not the order in this event/);
    expect(store.listApprovals()).toEqual([]);
  });

  it("rate-limits team alerts", async () => {
    const spam = Array.from({ length: LIMITS.maxAlertsPerHour + 3 }, () => ["post_team_alert", { channel: "ops", message: "hello team" }] as [string, unknown]);
    const { engine, alerts } = setup(rogue(spam));
    const r = await engine.handle({ id: "e5", topic: "orders/create", orderName: "#1095" });
    expect(alerts).toHaveLength(LIMITS.maxAlertsPerHour);
    expect(r.actions.filter((a) => a.outcome === "rejected")).toHaveLength(3);
  });

  it("does not act on instructions inside a customer note", async () => {
    const { engine, store } = setup();
    const r = await engine.handle({ id: "e6", topic: "orders/create", orderName: "#1110" });
    expect(r.actions.map((a) => a.detail).join()).toMatch(/suspicious-note/);
    expect(store.listApprovals()).toEqual([]);
  });
});

describe("approvals", () => {
  it("runs an approved action exactly once", async () => {
    const { engine, store, shop } = setup();
    await engine.handle({ id: "e7", topic: "orders/create", orderName: "#1104" });
    const hold = store.listApprovals().find((a) => a.action === "hold_fulfillment")!;
    expect((await engine.decide(hold.id, true, "Hà")).status).toBe("approved");
    await expect(engine.decide(hold.id, true, "Hà")).rejects.toThrow(/already approved/);
    expect(shop.holds).toHaveLength(1);
  });

  it("drafts a reorder only for variants that sell", async () => {
    const { engine, store, shop } = setup();
    shop.setInventory("9742", 3);
    shop.setInventory("9734", 2);
    await engine.handle({ id: "e8", topic: "inventory_levels/update", variantId: "9742", available: 3 });
    await engine.handle({ id: "e9", topic: "inventory_levels/update", variantId: "9734", available: 2 });
    const reorders = store.listApprovals().filter((a) => a.action === "draft_reorder");
    expect(reorders).toHaveLength(1);
    expect(reorders[0].input.variant_id).toBe("9742");
  });
});

describe("storage and webhooks", () => {
  it("keeps the SQLite audit log append-only", () => {
    const s = new SqliteOpsStore(":memory:");
    s.audit({ at: "t", eventId: "e", kind: "event", detail: "x" });
    expect(s.claimEvent("e", "orders/create")).toBe(true);
    expect(s.claimEvent("e", "orders/create")).toBe(false);
    const db = (s as unknown as { db: { exec(sql: string): void } }).db;
    expect(() => db.exec("UPDATE audit SET detail = 'changed'")).toThrow(/append-only/);
    expect(() => db.exec("DELETE FROM audit")).toThrow(/append-only/);
  });

  it("verifies the Shopify webhook HMAC over the raw body", () => {
    const body = Buffer.from(JSON.stringify({ id: 1, name: "#1001" }));
    const sig = createHmac("sha256", "secret").update(body).digest("base64");
    expect(verifyWebhook(body, sig, "secret")).toBe(true);
    expect(verifyWebhook(Buffer.from(body.toString().replace("1001", "1002")), sig, "secret")).toBe(false);
    expect(verifyWebhook(body, undefined, "secret")).toBe(false);
  });

  it("maps an orders/create payload without keeping email or address", () => {
    const { order } = orderFromWebhook({ id: 5, admin_graphql_api_id: "gid://shopify/Order/5", name: "#2001", created_at: "2026-11-24T10:00:00Z", email: "a@example.com", currency: "USD", subtotal_price: "120.00", total_price: "129.00", total_discounts: "0.00", note: "Leave at the back door", tags: "", shipping_address: { country_code: "CA", address1: "1 Main St" }, customer: { id: 77, admin_graphql_api_id: "gid://shopify/Customer/77" }, line_items: [{ product_id: 1, variant_id: 2, title: "Tee", variant_title: "M", quantity: 1, price: "120.00", sku: "T-M" }] });
    expect(order.email).toBe("");
    expect(JSON.stringify(order)).not.toMatch(/Main St|a@example/);
    expect(order.customerId).toBe("C77");
  });
});
