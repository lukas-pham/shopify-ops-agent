/**
 * What the agent may do on its own, what needs a person, and what it can never do.
 * This file is the contract with the merchant — the agent cannot change it, and it is enforced in code,
 * not in the prompt.
 */

export type Tier = "auto" | "approve";

export interface ActionRule {
  tier: Tier;
  why: string;
}

export const ACTIONS: Record<string, ActionRule> = {
  add_order_tags: { tier: "auto", why: "Reversible, visible in admin, used to route work" },
  post_team_alert: { tier: "auto", why: "Internal message only; rate limited" },
  hold_fulfillment: { tier: "approve", why: "Delays a customer's order" },
  draft_customer_email: { tier: "approve", why: "Customer-facing text; a person checks and sends it" },
  draft_reorder: { tier: "approve", why: "Spends money with a supplier" },
};

/** Never exposed to the agent as tools: refunds, cancellations, price or address edits, discounts. */
export const NEVER = ["refund", "cancel_order", "edit_address", "change_price", "create_discount"];

/** The only tags the agent may add. Anything else is rejected. */
export const ALLOWED_TAGS = [
  "high-value",
  "international",
  "first-order",
  "wholesale",
  "gift",
  "rush-request",
  "address-change-request",
  "damage-reported",
  "size-check",
  "suspicious-note",
  "delivery-instructions",
] as const;

export const LIMITS = {
  maxTagsPerOrder: 4,
  maxAlertsPerHour: 20,
  highValueOrderTotal: 500,
  maxToolCallsPerEvent: 8,
};

export const CHANNELS = ["ops", "support", "purchasing"] as const;
