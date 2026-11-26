import type { Order, SampleStore } from "./types";

/** What the engine reads from and does to the store. Two implementations: sample data and the Admin API. */
export interface ShopPort {
  readonly name: string;
  today(): string;
  lowStockThreshold(): number;
  order(name: string): Promise<Order | null>;
  customerStats(customerId: string): Promise<{ orders: number; total_spent: number; first_order_on: string | null; tags: string[] } | null>;
  /** sold_30d is null when the backend cannot compute a sales pace. */
  variantStock(variantId: string): Promise<{ product: string; variant: string; sku: string; on_hand: number; sold_30d: number | null } | null>;
  addOrderTags(orderName: string, tags: string[]): Promise<string[]>;
  holdFulfillment(orderName: string, reason: "INCORRECT_ADDRESS" | "OTHER", note: string): Promise<string>;
}

const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** In-memory shop over data/sample-store.json. Browser-safe. */
export class SampleShop implements ShopPort {
  readonly name = "sample";
  private data: SampleStore;
  readonly holds: { order: string; reason: string; note: string }[] = [];

  constructor(data: SampleStore) {
    this.data = structuredClone(data);
  }
  today() {
    return this.data.shop.today;
  }
  lowStockThreshold() {
    return this.data.shop.lowStockThreshold;
  }
  async order(name: string) {
    return this.data.orders.find((o) => o.name === name) ?? null;
  }
  async customerStats(customerId: string) {
    const c = this.data.customers.find((x) => x.id === customerId);
    if (!c) return null;
    const orders = this.data.orders.filter((o) => o.customerId === customerId && o.fulfillmentStatus !== "cancelled");
    return { orders: orders.length, total_spent: Math.round(orders.reduce((s, o) => s + o.total, 0) * 100) / 100, first_order_on: orders[0]?.createdAt.slice(0, 10) ?? null, tags: c.tags };
  }
  async variantStock(variantId: string) {
    for (const p of this.data.products) {
      const v = p.variants.find((x) => x.id === variantId);
      if (!v) continue;
      const since = shift(this.today(), -29);
      const sold = this.data.orders.filter((o) => o.createdAt.slice(0, 10) >= since && o.fulfillmentStatus !== "cancelled").flatMap((o) => o.lines).filter((l) => l.variantId === variantId).reduce((s, l) => s + l.quantity, 0);
      return { product: p.title, variant: v.title, sku: v.sku, on_hand: v.inventory, sold_30d: sold };
    }
    return null;
  }
  /** Used by the simulator to replay an inventory_levels/update webhook. */
  setInventory(variantId: string, qty: number) {
    for (const p of this.data.products) for (const v of p.variants) if (v.id === variantId) v.inventory = qty;
  }
  async addOrderTags(orderName: string, tags: string[]) {
    const o = this.data.orders.find((x) => x.name === orderName);
    if (!o) throw new Error(`No order ${orderName}`);
    o.tags = [...new Set([...o.tags, ...tags])];
    return o.tags;
  }
  async holdFulfillment(orderName: string, reason: "INCORRECT_ADDRESS" | "OTHER", note: string) {
    this.holds.push({ order: orderName, reason, note });
    return `Fulfillment of ${orderName} on hold (${reason})`;
  }
}

/**
 * Admin API implementation of the two store-changing actions and the customer lookup.
 * Operations validated against Admin API 2026-10 with the Shopify AI Toolkit.
 * Scopes: read_orders, write_orders, read_customers, read_products, read_inventory,
 * write_merchant_managed_fulfillment_orders (for holds).
 */
const TAGS_ADD = `mutation AddOrderTags($id: ID!, $tags: [String!]!) {
  tagsAdd(id: $id, tags: $tags) { node { id } userErrors { field message } }
}`;
const FULFILLMENT_ORDERS = `query OrderFulfillmentOrders($id: ID!) {
  order(id: $id) { fulfillmentOrders(first: 10) { nodes { id status } } }
}`;
const HOLD = `mutation HoldFulfillmentOrder($id: ID!, $fulfillmentHold: FulfillmentOrderHoldInput!) {
  fulfillmentOrderHold(id: $id, fulfillmentHold: $fulfillmentHold) {
    fulfillmentOrder { id status }
    userErrors { field message }
  }
}`;
const VARIANT = `query VariantStock($id: ID!) {
  productVariant(id: $id) { title sku inventoryQuantity product { title } }
}`;
const CUSTOMER = `query CustomerStats($id: ID!) {
  customer(id: $id) { numberOfOrders amountSpent { amount currencyCode } createdAt tags }
}`;

export class ShopifyAdmin {
  constructor(
    private domain: string,
    private token: string,
    private version = "2026-10",
  ) {}

  async gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await fetch(`https://${this.domain}/admin/api/${this.version}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": this.token },
      body: JSON.stringify({ query, variables }),
    });
    const json = (await res.json()) as { data?: T; errors?: unknown };
    if (!res.ok || json.errors) throw new Error(`Shopify Admin API ${res.status}: ${JSON.stringify(json.errors ?? "").slice(0, 200)}`);
    return json.data as T;
  }

  async addTags(orderGid: string, tags: string[]) {
    const d = await this.gql<{ tagsAdd: { userErrors: { message: string }[] } }>(TAGS_ADD, { id: orderGid, tags });
    if (d.tagsAdd.userErrors.length) throw new Error(d.tagsAdd.userErrors.map((e) => e.message).join("; "));
  }

  async hold(orderGid: string, reason: "INCORRECT_ADDRESS" | "OTHER", note: string) {
    const d = await this.gql<{ order: { fulfillmentOrders: { nodes: { id: string; status: string }[] } } | null }>(FULFILLMENT_ORDERS, { id: orderGid });
    const open = d.order?.fulfillmentOrders.nodes.filter((f) => f.status === "OPEN") ?? [];
    for (const f of open) {
      // A fixed handle per app makes a retried approval fail cleanly instead of stacking holds.
      const r = await this.gql<{ fulfillmentOrderHold: { userErrors: { message: string }[] } }>(HOLD, { id: f.id, fulfillmentHold: { reason, reasonNotes: note.slice(0, 255), handle: "ops-agent" } });
      if (r.fulfillmentOrderHold.userErrors.length) throw new Error(r.fulfillmentOrderHold.userErrors.map((e) => e.message).join("; "));
    }
    return open.length;
  }

  async customer(customerGid: string) {
    return this.gql<{ customer: { numberOfOrders: string; amountSpent: { amount: string }; createdAt: string; tags: string[] } | null }>(CUSTOMER, { id: customerGid });
  }
}

/**
 * ShopPort for a real store. Orders come from the webhook payload (cached by name when the event arrives),
 * so the agent sees exactly what Shopify sent. Sales pace per variant is not computed on a real store yet
 * (sold_30d = null); see README known gaps.
 */
export class ShopifyShop implements ShopPort {
  readonly name = "shopify";
  private orders = new Map<string, Order & { gid: string; customerGid: string | null }>();

  constructor(
    private admin: ShopifyAdmin,
    private threshold = 5,
  ) {}

  today() {
    return new Date().toISOString().slice(0, 10);
  }
  lowStockThreshold() {
    return this.threshold;
  }
  remember(order: Order, gid: string, customerGid: string | null) {
    this.orders.set(order.name, { ...order, gid, customerGid });
    if (this.orders.size > 500) this.orders.delete(this.orders.keys().next().value!);
  }
  async order(name: string) {
    return this.orders.get(name) ?? null;
  }
  async customerStats(customerId: string) {
    const gid = [...this.orders.values()].find((o) => o.customerId === customerId)?.customerGid;
    if (!gid) return null;
    const d = await this.admin.customer(gid);
    if (!d.customer) return null;
    return { orders: Number(d.customer.numberOfOrders), total_spent: Number(d.customer.amountSpent.amount), first_order_on: null, tags: d.customer.tags };
  }
  async variantStock(variantId: string) {
    const d = await this.admin.gql<{ productVariant: { title: string; sku: string | null; inventoryQuantity: number | null; product: { title: string } } | null }>(VARIANT, { id: `gid://shopify/ProductVariant/${variantId}` });
    const v = d.productVariant;
    return v ? { product: v.product.title, variant: v.title, sku: v.sku ?? "", on_hand: v.inventoryQuantity ?? 0, sold_30d: null } : null;
  }
  async addOrderTags(orderName: string, tags: string[]) {
    const o = this.orders.get(orderName);
    if (!o) throw new Error(`Order ${orderName} not in this event`);
    await this.admin.addTags(o.gid, tags);
    o.tags = [...new Set([...o.tags, ...tags])];
    return o.tags;
  }
  async holdFulfillment(orderName: string, reason: "INCORRECT_ADDRESS" | "OTHER", note: string) {
    const o = this.orders.get(orderName);
    if (!o) throw new Error(`Order ${orderName} not known`);
    const n = await this.admin.hold(o.gid, reason, note);
    return `Held ${n} fulfillment order(s) of ${orderName} (${reason})`;
  }
}
