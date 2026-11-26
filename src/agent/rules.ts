import { LIMITS } from "../policy";
import type { Order } from "../types";

/** Tags any person would add without thinking. Code, not AI: free, instant, predictable. */
export function orderRules(order: Order, stats: { orders: number; tags: string[] } | null): string[] {
  const tags: string[] = [];
  if (order.total >= LIMITS.highValueOrderTotal) tags.push("high-value");
  if (order.shippingCountry && order.shippingCountry !== "US") tags.push("international");
  if (stats && stats.orders <= 1) tags.push("first-order");
  if (stats?.tags.includes("wholesale")) tags.push("wholesale");
  return tags.filter((t) => !order.tags.includes(t));
}
