// Billing rules for a visit's itemized `costs` list.
//
// Office charge (issue #27): every bill gets one server-computed
// "office-charge" line equal to OFFICE_CHARGE_RATE × the sum of its
// "vet-fee" lines, rounded half-up to the cent. It is not taxable, no visit
// type is exempt, and it is only (re)computed when a bill's costs are written
// — existing bills are never backfilled.

export const COST_TYPES = ["vet-fee", "office-charge", "medication", "procedure", "other"];

function parseRate(raw) {
  if (raw === undefined || raw === "") return 0.1;
  const rate = Number(raw);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error(`OFFICE_CHARGE_RATE must be a number between 0 and 1, got "${raw}"`);
  }
  return rate;
}

// Single source of truth for the rate. Override with OFFICE_CHARGE_RATE (e.g. 0.1).
export const OFFICE_CHARGE_RATE = parseRate(process.env.OFFICE_CHARGE_RATE);

const toCents = (amount) => Math.round((Number(amount) || 0) * 100);

// Integer math so e.g. 10% of $40.05 is exactly $4.01 (half-up), not a float artefact.
function percentOfCents(cents, rate) {
  const basisPoints = Math.round(rate * 10000);
  return Math.floor((cents * basisPoints + 5000) / 10000);
}

export function officeChargeItemLabel(rate = OFFICE_CHARGE_RATE) {
  const pct = Number((rate * 100).toFixed(2));
  return `Office charge (${pct}% of veterinarian fee)`;
}

// A bill is "categorized" when every line has a known type. Legacy bills
// (written before #27) have untyped lines; we never guess which one is the
// vet fee, so they get no office charge until staff categorize them.
export function isCategorized(costs) {
  return costs.every((c) => COST_TYPES.includes(c.type));
}

// Returns a new costs list with exactly one correct office-charge line (or none).
export function applyOfficeCharge(costs, rate = OFFICE_CHARGE_RATE) {
  const lines = costs.filter((c) => c.type !== "office-charge");
  if (!isCategorized(lines)) return lines;

  const vetFeeCents = lines.filter((c) => c.type === "vet-fee").reduce((sum, c) => sum + toCents(c.amount), 0);
  const chargeCents = percentOfCents(vetFeeCents, rate);
  if (vetFeeCents <= 0 || chargeCents <= 0) return lines;

  return [
    ...lines,
    { item: officeChargeItemLabel(rate), amount: chargeCents / 100, type: "office-charge", taxable: false },
  ];
}

// The input cap on cost lines the caller writes. The server-added office-charge
// line doesn't count, so a full bill can be read back and resent unchanged.
export const MAX_COST_LINES = 50;

// Amounts must be whole cents: rounding 1.005 silently would make the line and
// the total disagree (#28), so it is refused instead.
export function isWholeCents(amount) {
  return typeof amount === "number" && Number.isFinite(amount) && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-6;
}

// Returns a message naming the first problem with a caller's cost list, or null.
export function costsError(costs) {
  if (!Array.isArray(costs)) return "costs must be a list of cost lines";
  const bad = costs.find((c) => !isWholeCents(c?.amount));
  if (bad) return `Cost amount ${bad?.amount} for "${String(bad?.item ?? "")}" must be in whole cents (at most 2 decimal places). Nothing was saved.`;
  const lines = costs.filter((c) => c?.type !== "office-charge").length;
  if (lines > MAX_COST_LINES) return `A bill can have at most ${MAX_COST_LINES} cost lines, not counting the office charge. Nothing was saved.`;
  return null;
}

export function totalOf(costs) {
  return costs.reduce((sum, c) => sum + toCents(c.amount), 0) / 100;
}
