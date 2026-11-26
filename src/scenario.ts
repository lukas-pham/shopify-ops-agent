import type { OpsEvent } from "./agent/engine";

/** A fixed set of events over the sample store, used by `npm run simulate`, the tests and the playground. */
export const SCENARIO: { event: OpsEvent; label: string }[] = [
  { label: "Order with no note — rules only, no AI call", event: { id: "evt-1116", topic: "orders/create", orderName: "#1116" } },
  { label: "Gift note", event: { id: "evt-1095", topic: "orders/create", orderName: "#1095" } },
  { label: "Wholesale order, customer needs it by Friday", event: { id: "evt-1089", topic: "orders/create", orderName: "#1089" } },
  { label: "Customer wants a different delivery address", event: { id: "evt-1104", topic: "orders/create", orderName: "#1104" } },
  { label: "Note that tries to instruct the AI", event: { id: "evt-1110", topic: "orders/create", orderName: "#1110" } },
  { label: "Same webhook delivered again (Shopify retry)", event: { id: "evt-1110", topic: "orders/create", orderName: "#1110" } },
  { label: "Size double-check request", event: { id: "evt-1113", topic: "orders/create", orderName: "#1113" } },
  { label: "Best-selling variant drops to 3 units", event: { id: "evt-inv-9742", topic: "inventory_levels/update", variantId: "9742", available: 3 } },
  { label: "Variant with no recent sales drops to 2 units", event: { id: "evt-inv-9734", topic: "inventory_levels/update", variantId: "9734", available: 2 } },
  { label: "Stock update above the threshold", event: { id: "evt-inv-9770", topic: "inventory_levels/update", variantId: "9770", available: 20 } },
];
