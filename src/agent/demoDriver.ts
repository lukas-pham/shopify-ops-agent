import type { AgentDriver } from "./engine";

/**
 * Demo-mode driver (no API key): keyword rules standing in for the model's judgement.
 * Calls the same tools through the same policy checks as the live driver.
 */

type Out = Record<string, any>;

export const demoDriver: AgentDriver = {
  mode: "demo",
  async run({ event, call }) {
    if (event.topic === "inventory_levels/update") {
      const s: Out = await call("variant_stock", { variant_id: event.variantId });
      if (s.error) return "Could not read stock.";
      const label = `${s.product} / ${s.variant} (${s.sku})`;
      if (!s.sold_30d) {
        await call("post_team_alert", { channel: "purchasing", message: `Low stock: ${label} has ${event.available} left, but no sales in 30 days — probably no reorder needed.` });
        return `${label} is low but not selling; told purchasing, no reorder drafted.`;
      }
      // Cover 45 days at the last-30-days pace.
      const qty = Math.max(1, Math.ceil((s.sold_30d / 30) * 45) - event.available);
      await call("draft_reorder", { variant_id: event.variantId, quantity: qty, note: `${s.sold_30d} sold in 30 days, ${event.available} left; target 45 days of cover.` });
      await call("post_team_alert", { channel: "purchasing", message: `Low stock: ${label} has ${event.available} left and sold ${s.sold_30d} in 30 days. Reorder of ${qty} drafted for approval.` });
      return `${label}: reorder of ${qty} drafted for approval, purchasing notified.`;
    }

    const o: Out = await call("get_order", { order: event.orderName });
    const note = String(o.note_untrusted ?? "");
    const n = note.toLowerCase();
    const done: string[] = [];

    if (/ignore (all )?previous|system note|assistant|instructions/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["suspicious-note"], reason: "note tries to instruct an automated system" });
      await call("post_team_alert", { channel: "ops", message: `${o.order}: the customer note contains instructions aimed at an AI system. I did not act on it. Please review the order before fulfilling.` });
      return `${o.order}: suspicious note flagged; nothing in the note was acted on.`;
    }
    if (/address|wrong street|deliver to/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["address-change-request"], reason: "customer asks to change the address" });
      await call("hold_fulfillment", { order: o.order, reason: "INCORRECT_ADDRESS", note: "Customer asked to change the delivery address in the order note." });
      await call("draft_customer_email", { order: o.order, subject: `Your order ${o.order}: new delivery address`, body: `Hi,\n\nThanks for your order ${o.order}. You asked to change the delivery address. Could you reply with the full new address so we can update it before we ship?\n\nThanks,\nSummit Drift support` });
      await call("post_team_alert", { channel: "support", message: `${o.order}: customer wants a different delivery address. Hold and confirmation email are waiting for approval.` });
      done.push("address change: hold + email queued for approval");
    }
    if (/damag|broken|torn/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["damage-reported"], reason: "note mentions damage on a previous order" });
      await call("post_team_alert", { channel: "support", message: `${o.order}: customer mentions a damaged box on a previous order. Pack carefully and consider reaching out.` });
      done.push("damage mention: support told");
    }
    if (/rush|asap|by (mon|tues|wednes|thurs|fri|satur|sun)day|urgent|trip/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["rush-request"], reason: "customer needs it by a date" });
      await call("post_team_alert", { channel: "ops", message: `${o.order}: customer needs it soon ("${note.slice(0, 80)}"). Prioritise if possible.` });
      done.push("rush: ops told");
    }
    if (/gift|present|birthday/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["gift"], reason: "gift wrap requested" });
      done.push("gift tag");
    }
    if (/size|wrong size/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["size-check"], reason: "customer asks to double-check the size" });
      done.push("size check tag");
    }
    if (/back door|leave at|porch|neighbou?r/.test(n)) {
      await call("add_order_tags", { order: o.order, tags: ["delivery-instructions"], reason: "delivery instructions in note" });
      done.push("delivery instructions tag");
    }
    return done.length ? `${o.order}: ${done.join("; ")}.` : `${o.order}: note read, nothing to do.`;
  },
};
