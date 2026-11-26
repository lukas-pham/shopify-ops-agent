import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { demoDriver } from "./agent/demoDriver";
import { Engine, type Notifier, type OpsEvent } from "./agent/engine";
import { liveDriver } from "./agent/liveDriver";
import { SampleShop, ShopifyAdmin, ShopifyShop, type ShopPort } from "./shop";
import { SqliteOpsStore } from "./sqlite";
import type { Order, SampleStore } from "./types";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Shopify webhook HMAC: base64 HMAC-SHA256 of the raw body with the app's client secret. */
export function verifyWebhook(rawBody: Buffer, hmacHeader: string | undefined, secret: string): boolean {
  if (!hmacHeader) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(hmacHeader, "base64");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Maps an orders/create webhook payload (REST JSON) onto the engine's Order type. No email or address kept. */
export function orderFromWebhook(p: Record<string, any>): { order: Order; gid: string; customerGid: string | null } {
  const order: Order = {
    id: String(p.id),
    name: p.name,
    createdAt: p.created_at,
    customerId: p.customer?.id ? `C${p.customer.id}` : "",
    email: "",
    shippingCountry: p.shipping_address?.country_code ?? "",
    lines: (p.line_items ?? []).map((l: any) => ({ productId: String(l.product_id ?? ""), variantId: String(l.variant_id ?? ""), sku: l.sku ?? "", title: l.title, variantTitle: l.variant_title ?? "", quantity: l.quantity, price: Number(l.price) })),
    subtotal: Number(p.subtotal_price),
    discount: Number(p.total_discounts ?? 0),
    discountTitle: p.discount_codes?.[0]?.code ?? null,
    shipping: Number(p.total_shipping_price_set?.shop_money?.amount ?? 0),
    total: Number(p.total_price),
    currency: p.currency,
    financialStatus: "paid",
    fulfillmentStatus: "unfulfilled",
    tracking: null,
    note: p.note ?? null,
    tags: String(p.tags ?? "").split(",").map((t: string) => t.trim()).filter(Boolean),
  };
  return { order, gid: p.admin_graphql_api_id, customerGid: p.customer?.admin_graphql_api_id ?? null };
}

const notifier: Notifier = {
  async alert(channel, message) {
    console.log(`[alert #${channel}] ${message}`);
    if (process.env.SLACK_WEBHOOK_URL) await fetch(process.env.SLACK_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: `#${channel}: ${message}` }) }).catch(() => undefined);
  },
};

const { SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_TOKEN } = process.env;
const shop: ShopPort = SHOPIFY_STORE_DOMAIN && SHOPIFY_ADMIN_TOKEN ? new ShopifyShop(new ShopifyAdmin(SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_TOKEN), Number(process.env.LOW_STOCK_THRESHOLD || 5)) : new SampleShop(JSON.parse(readFileSync(join(root, "data", "sample-store.json"), "utf8")) as SampleStore);
const store = new SqliteOpsStore(process.env.OPS_DB || join(root, "data", "ops.db"));
export const engine = new Engine(shop, store, notifier, process.env.ANTHROPIC_API_KEY ? liveDriver() : demoDriver);

export const app = express();

// Raw body is needed for the HMAC check, so parse JSON only after verifying.
app.post("/webhooks", express.raw({ type: "application/json", limit: "1mb" }), (req, res) => {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret || !verifyWebhook(req.body as Buffer, req.get("x-shopify-hmac-sha256"), secret)) return res.status(401).send("bad hmac");
  const topic = req.get("x-shopify-topic");
  // Event-Id is shared by every delivery of the same merchant action; Webhook-Id identifies one delivery.
  const eventId = req.get("x-shopify-event-id") || req.get("x-shopify-webhook-id") || "";
  const payload = JSON.parse((req.body as Buffer).toString("utf8"));
  let event: OpsEvent | null = null;
  if (topic === "orders/create") {
    const { order, gid, customerGid } = orderFromWebhook(payload);
    if (shop instanceof ShopifyShop) shop.remember(order, gid, customerGid);
    event = { id: eventId, topic, orderName: order.name };
  } else if (topic === "inventory_levels/update") {
    // The payload has the inventory item, not the variant; resolving it needs one Admin API lookup (see README gaps).
    event = payload.variant_id ? { id: eventId, topic, variantId: String(payload.variant_id), available: Number(payload.available) } : null;
  }
  // Answer fast (Shopify waits 5 s), then work.
  res.status(200).send("ok");
  if (event && eventId) void engine.handle(event).then((r) => console.log(`[${r.eventId}] ${r.summary}`));
});

app.use(express.json());
app.get("/approvals", (_req, res) => res.json(store.listApprovals("pending")));
app.post("/approvals/:id/:decision(approve|reject)", async (req, res) => {
  const by = String(req.body?.by || "").trim();
  if (!by) return res.status(400).json({ error: "Say who decides: { by: 'name' }" });
  try {
    res.json(await engine.decide(req.params.id, req.params.decision === "approve", by));
  } catch (err) {
    res.status(409).json({ error: (err as Error).message });
  }
});
app.get("/audit", (req, res) => res.json(store.auditLog(req.query.event ? String(req.query.event) : undefined)));

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT || 8791);
  app.listen(port, () => console.log(`Ops agent on :${port} — ${process.env.ANTHROPIC_API_KEY ? "live" : "demo"} mode, shop: ${shop.name}`));
}
