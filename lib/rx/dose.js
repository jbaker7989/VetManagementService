// Deterministic label arithmetic only. No model, network or prescription persistence (#45).
import { weightRangeFor } from "./weightRanges.js";
function parseMaxAge(raw) {
  if (raw === undefined || raw === "") return 30;
  const days = Number(raw);
  if (!String(raw).trim() || !Number.isFinite(days) || days < 0 || days > Number.MAX_SAFE_INTEGER / 86400000) {
    throw new Error(`RX_WEIGHT_MAX_AGE_DAYS must be a finite nonnegative number of days, got "${raw}"`);
  }
  return days;
}
export const RX_WEIGHT_MAX_AGE_DAYS = parseMaxAge(process.env.RX_WEIGHT_MAX_AGE_DAYS);
function parseTabletTolerance(raw) {
  if (raw === undefined || raw === "") return 10;
  const pct = Number(raw);
  if (!String(raw).trim() || !Number.isFinite(pct) || pct <= 0 || pct > 25) {
    throw new Error("RX_TABLET_TOLERANCE_PCT must be a positive finite number at most 25");
  }
  return pct;
}
export const RX_TABLET_TOLERANCE_PCT = parseTabletTolerance(process.env.RX_TABLET_TOLERANCE_PCT);
const refuse = (reason) => ({ kind: "unparseable", reason });

// Decimal rationals, including JS numbers serialized in exponent notation. No floating point
// multiplication or rounding occurs in dose calculations or tablet range comparisons.
function decimal(value) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value).replace(/^\./, "0."));
  if (!match) throw new Error("Invalid decimal");
  const exponent = Number(match[3] ?? 0) - (match[2]?.length ?? 0);
  return { n: BigInt(match[1] + (match[2] ?? "")) * 10n ** BigInt(Math.max(0, exponent)), d: 10n ** BigInt(Math.max(0, -exponent)) };
}
const mul = (a, b) => ({ n: a.n * b.n, d: a.d * b.d });
const div = (a, b) => ({ n: a.n * b.d, d: a.d * b.n });
const compare = (a, b) => a.n * b.d < b.n * a.d ? -1 : a.n * b.d > b.n * a.d ? 1 : 0;
function round(a, places = 1) {
  const scale = 10n ** BigInt(places);
  const integer = (a.n * scale * 2n + a.d) / (a.d * 2n);
  if (integer > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Result out of range");
  return Number(integer) / Number(scale);
}
/** Half-up to `places` decimals as a plain decimal string, without Number conversion. */
function fixed(a, places) {
  const scale = 10n ** BigInt(places);
  const digits = ((a.n * scale * 2n + a.d) / (a.d * 2n)).toString().padStart(places + 1, "0");
  return places ? `${digits.slice(0, -places)}.${digits.slice(-places)}` : digits;
}
// decimal() always has a power-of-ten denominator, so its exact plain form has this many decimals.
const places = (a) => a.d.toString().length - 1;
const plain = (a) => fixed(a, places(a));
const equals = (a, b) => compare(a, b) === 0;
const LB_PER_KG_TEXT = "2.20462";
const LB_PER_KG = decimal(LB_PER_KG_TEXT);
const positive = (n) => typeof n === "number" && Number.isFinite(n) && n > 0;

const NUM = "(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
const RATE = new RegExp(`(?<![\\w.,/+−-])(${NUM})(?:\\s*(?:to|[–—-])\\s*(${NUM}))?\\s*(?:mg|milligrams?)(?:\\s*\\(mg\\))?\\s*(?:/\\s*(?:per\\s+)?|per\\s+)(kilograms?|kg|pounds?|lb)\\b(?:\\s*\\((?:(?:mg\\s*)?/\\s*)?(?:kg|lb)\\))?`, "gi");

function frequency(text) {
  // Keep the matched substring exactly as printed, including duration, route and punctuation.
  const match = /\b(?:once(?: or twice)?\s+(?:daily|monthly|a (?:day|month|week))|twice\s+(?:daily|weekly|a (?:day|week)|per week)|(?:two|three|four) times daily|every\s+\d+(?:\s+to\s+\d+)?\s+(?:hours?|days?|weeks?)|at\s+\d+-hour intervals|daily|monthly|as a single(?:,? daily)? dose|single daily dose|as a single injection|on (?:the )?(?:first day|day 1)[^.;]*)(?=[\s.,;]|$)[\s\S]*/i.exec(text);
  return match?.[0] ?? "";
}

/** Conservative grammar. Unsupported or ambiguous amounts return only kind/reason, never rates. */
export function parseLabelAmount(quote) {
  if (typeof quote !== "string" || !quote.trim() || quote.length > 20000) return refuse("invalid-quote");
  if (/square (?:met(?:er|re)|inch)|\bm\s*[²2]\b|\/\s*m²|body surface|\bBSA\b/i.test(quote)) return refuse("body-surface-area");
  if (/(?:per\s+|\/)(?:animal|head|dog|cat)\b/i.test(quote)) return refuse("per-animal");
  if (/\bppm\b|parts per million|\bg\s*\/\s*ton|(?:in|of|per) (?:the )?feed|(?:in|per) (?:the )?(?:drinking )?water|gallons? of (?:warm )?water/i.test(quote)) return refuse("feed-or-water");
  if (/as directed|do not administer|never administer|not recommended/i.test(quote)) return refuse("as-directed");
  if (/(?:\b|(?<=\d))(?:IU|units?|mcg|micrograms?|µg|μg|grams?)\b|\d\s*g\b|%/i.test(quote)) return refuse("unsupported-unit");
  if (/(?:not (?:to )?exceed|maximum (?:total )?(?:dose|dosage))[^.;]*?\d[^.;]*?\bmg\b|titrat|\b(?:double|halve|adjust)\b|dose adjustments?|increase (?:the dose|as needed)|up to (?:a (?:maximum|dose) of )?\d+(?:\.\d+)?\s*mg/i.test(quote)) return refuse("dose-cap-or-titration");
  if (/divided|divide total|continuous|infusion|\bmg\s*\/\s*(?:kg|lb)\s*\/|\bmg\s*\/\s*(?:kg|lb)\s+per\s+(?:hour|minute)/i.test(quote)) return refuse("divided-dose");
  if (/\b(?:mL|milliliters?|millilitres?)\b/i.test(quote)) return refuse("volume-without-mg-rate");
  const matches = [...quote.matchAll(RATE)];
  if (!matches.length) return refuse("no-per-weight-amount");
  if (matches.some((m) => [m[1], m[2] ?? m[1]].some((raw) => !Number.isFinite(Number(raw)) || Number(raw) > Number.MAX_SAFE_INTEGER || compare(decimal(raw), decimal(Number(raw))) !== 0))) return refuse("unsupported-numeric-precision");
  const rates = matches.map((m) => ({
    start: m.index, end: m.index + m[0].length, unit: /^(?:kg|kilogram)/i.test(m[3]) ? "perKg" : "perLb",
    range: { min: Number(m[1]), max: Number(m[2] ?? m[1]) },
  }));
  if (rates.some((r) => !positive(r.range.min) || !positive(r.range.max) || r.range.min > r.range.max)) return refuse("invalid-rate");
  // A recognized amount must not hide any extra mass amount or fraction/exponent/sign prefix.
  let rest = quote;
  for (const r of [...rates].reverse()) rest = rest.slice(0, r.start) + " ".repeat(r.end - r.start) + rest.slice(r.end);
  if (/\d\s*(?:mg|milligrams?)\b/i.test(rest) || rates.some((r) => /[\d.,/+−-]$/.test(quote.slice(0, r.start)))) return refuse("ambiguous-amount");
  const groups = [];
  for (const rate of rates) {
    const previous = groups.at(-1);
    const between = previous ? quote.slice(previous.end, rate.start) : "";
    // A different-unit amount directly inside parentheses is an equivalent display rate.
    if (previous && !previous[rate.unit] && /^(?:\s*(?:of )?body weight)?\s*\(\s*$/i.test(between)) {
      previous[rate.unit] = rate.range;
      previous.end = rate.end;
      // FDA rates are often rounded equivalents; reject contradictory pairs. kg is authoritative.
      if (["min", "max"].some((k) => {
        const converted = mul(decimal(previous.perLb[k]), LB_PER_KG);
        const kg = decimal(previous.perKg[k]);
        const difference = converted.n * kg.d - kg.n * converted.d;
        return compare({ n: difference < 0n ? -difference : difference, d: converted.d * kg.d }, mul(kg, decimal("0.05"))) > 0;
      })) return refuse("conflicting-equivalent-rates");
    } else groups.push({ label: null, perKg: null, perLb: null, [rate.unit]: rate.range, start: rate.start, end: rate.end });
  }
  if (groups.length > 1) {
    const loading = groups.length === 2 && /\bloading\b|(?:first day|day[ -]?1)/i.test(quote.slice(0, groups[1].start)) && /maintenance|thereafter|after day 1|each following day|then/i.test(quote);
    if (loading) { groups[0].label = "loading"; groups[1].label = "maintenance"; }
    else if (groups.some((g, i) => i > 0 && !/\bor\s*$/i.test(quote.slice(groups[i - 1].end, g.start)))) return refuse("ambiguous-regimens");
  }
  const phases = groups.map((g, i) => {
    const end = groups[i + 1]?.start ?? quote.length;
    let segment = quote.slice(g.end, end);
    // Strip only an explicit alternative separator; preserve the original schedule's spelling.
    if (i < groups.length - 1 && !g.label) segment = segment.replace(/\s+or\s*$/i, "");
    if (g.label === "loading") segment = segment
      .replace(/(?<=\.)\s+For all treatments after day 1,[\s\S]*$/i, "")
      .replace(/(?:[,;]\s*|\s+)(?:thereafter|then|followed by|maintenance)\b[\s\S]*$/i, "");
    let frequencyText = frequency(segment);
    if (!frequencyText && i === 0) frequencyText = frequency(quote.slice(0, g.start)).replace(/\s+(?:at (?:a |the )?(?:minimum |recommended )?(?:dose|dosage) of)[\s\S]*$/i, "");
    return { label: g.label, perKg: g.perKg, perLb: g.perLb, frequencyText };
  });
  return { kind: "per-weight", unit: "mg", perKg: phases.length === 1 ? phases[0].perKg : null,
    perLb: phases.length === 1 ? phases[0].perLb : null, phases, frequencyText: phases.length === 1 ? phases[0].frequencyText : "" };
}

// Dates come from server ISO timestamps. Reject calendar rollover (Date.parse accepts Nov 31).
function recordedTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return NaN;
  const time = Date.parse(value);
  const canonical = value.includes(".") ? value : value.replace("Z", ".000Z");
  return Number.isFinite(time) && new Date(time).toISOString() === canonical ? time : NaN;
}

/** Caller renders refusal reasons as "calculate manually" or requests a current recorded weight. */
export function calculateDose({ section, labelAmountQuote, patient, now, maxAgeDays = RX_WEIGHT_MAX_AGE_DAYS, weightRange = weightRangeFor(patient?.species) } = {}) {
  if (!positive(patient?.weightKg)) return refuse("weight-missing-or-invalid");
  // #239: a weight outside the species' plausible range is a recording slip, not a dose input. Fail closed
  // when the species has no range. Callers never pass weightRange; the #94 arithmetic tests do, to sweep every weight.
  if (!weightRange) return refuse("weight-range-unknown");
  const { minKg, maxKg } = weightRange;
  if (!positive(minKg) || !positive(maxKg) || minKg > maxKg) return refuse("weight-range-unknown");
  if (patient.weightKg < minKg || patient.weightKg > maxKg) return refuse("weight-implausible");
  if (!patient.weightRecordedAt) return refuse("weight-date-missing");
  const time = now instanceof Date ? now.getTime() : typeof now === "number" ? now : typeof now === "string" ? Date.parse(now) : NaN;
  const recorded = recordedTime(patient.weightRecordedAt);
  if (!Number.isFinite(time) || !Number.isFinite(recorded) || recorded > time) return refuse("weight-date-invalid");
  if (typeof maxAgeDays !== "number" || !Number.isFinite(maxAgeDays) || maxAgeDays < 0 || maxAgeDays > Number.MAX_SAFE_INTEGER / 86400000) return refuse("invalid-max-age-days");
  if (time - recorded > maxAgeDays * 86400000) return refuse("weight-stale");
  if (typeof section?.text !== "string" || typeof labelAmountQuote !== "string" || !section.text.replace(/\s+/g, " ").includes(labelAmountQuote.replace(/\s+/g, " "))) return refuse("quote-not-in-section");
  const parsed = parseLabelAmount(labelAmountQuote);
  if (parsed.kind === "unparseable") return parsed;
  try {
    const kg = decimal(patient.weightKg);
    const phases = parsed.phases.map((phase) => {
      const unit = phase.perKg ? "kg" : "lb";
      const weight = phase.perKg ? kg : mul(kg, LB_PER_KG);
      const rate = phase.perKg ?? phase.perLb;
      const low = decimal(rate.min), high = decimal(rate.max);
      // minMg/maxMg always use the exact weight; the display below never feeds back into them.
      const minMg = round(mul(low, weight));
      const maxMg = round(mul(high, weight));
      const lowMg = fixed(mul(low, weight), 1), highMg = fixed(mul(high, weight), 1);
      // #94: every displayed number must multiply out to the displayed result. The recorded kg is shown
      // exactly. Pounds are shown with the fewest decimals (at least 2, at most exact) at which the shown
      // rate × shown pounds rounds to the same mg at both ends of the range.
      let shownWeight = plain(weight);
      if (unit === "lb") {
        for (let p = Math.min(2, places(weight)); p < places(weight); p++) {
          const candidate = decimal(fixed(weight, p));
          if (fixed(mul(low, candidate), 1) === lowMg && fixed(mul(high, candidate), 1) === highMg) { shownWeight = fixed(weight, p); break; }
        }
      }
      const range = equals(low, high) ? plain(low) : `${plain(low)}–${plain(high)}`;
      const result = minMg === maxMg ? lowMg : `${lowMg}–${highMg}`;
      const conversion = unit === "lb" ? `${plain(kg)} kg × ${LB_PER_KG_TEXT} = ${shownWeight} lb; ` : "";
      return { label: phase.label, minMg, maxMg, isRange: rate.min !== rate.max,
        formula: `${conversion}${range} mg/${unit} × ${shownWeight} ${unit} = ${result} mg${phase.frequencyText ? ` ${phase.frequencyText}` : ""}`,
        frequencyText: phase.frequencyText };
    });
    return { kind: "calculated", phases };
  } catch { return refuse("numeric-result-out-of-range"); }
}

function tabletStrengths(section) {
  const block = typeof section?.text === "string" ? /\(a\)\s*Specifications[.\s—–:-]*([\s\S]*?)(?=\n?\(b\)|$)/i.exec(section.text)?.[1] : null;
  if (!block || !/\b(?:tablet|caplet|chewable)s?\b/i.test(block)) return [];
  const strengths = [];
  // Each statement is scoped to one formulation, so a scored product cannot authorize halves
  // for a different strength elsewhere in the specifications.
  const statements = block.split(/\n|(?<!\d)\.\s+/);
  for (const text of statements) {
    const match = new RegExp(`Each\\s+(?:(?:half[- ]scored|scored|unscored|flavored|chewable)\\s+)*(?:tablet|caplet|chewable)\\s+contains\\s+((?:${NUM}\\s*(?:,\\s*(?:or\\s+)?|or\\s+))*(?:${NUM}))\\s*(?:milligrams?\\s*(?:\\(mg\\))?|mg)\\b`, "i").exec(text);
    if (!match) continue;
    // Multiple active ingredients, unspecified quantities, ranges or other mass units cannot
    // be reduced to one strength. Refuse the entire combination formulation.
    const remainder = text.slice(match.index + match[0].length);
    if (/\d\s*(?:mg|mcg|µg|micrograms?|milligrams?)\b|\band\b|\bequivalent\b/i.test(remainder)) return [];
    const separatelyScored = (block.match(/\bEach\b/gi)?.length === 1) && /\b(?:tablets?|caplets?|chewables?) (?:are|is) (?:half[- ]?)?scored\b/i.test(block);
    const scored = (/\bscored\b/i.test(text) || separatelyScored) && !/\bunscored\b|not scored|non[- ]scored/i.test(text);
    for (const token of match[1].match(new RegExp(NUM, "g"))) {
      const strengthMg = Number(token);
      if (positive(strengthMg)) strengths.push({ strengthMg, scored });
    }
  }
  return strengths;
}

// Only total mg amounts constrain tablet delivery. Per-weight limits belong to the
// caller's dose range, and must not be mistaken for total-dose maximums.
function labeledMaximum(text) {
  const clauses = new RegExp(`(?:\\b(?:not\\s+(?:to\\s+)?exceed|maximum\\s+(?:total\\s+)?(?:dose|dosage))\\s+((?:[^.;\\n]|\\.(?=\\d))*?)|\\bup\\s+to(?:\\s+a\\s+(?:maximum|dose)\\s+of)?\\s+(${NUM})\\s*)\\b(?:mg|milligrams?)\\b(?:\\s*\\(mg\\))?`, "gi");
  const amount = new RegExp(`^\\s*(?:(?:of|is)\\s+)?(${NUM})\\s*$`, "i");
  let cap = null, unparseable = false;
  for (const match of String(text ?? "").matchAll(clauses)) {
    const suffix = text.slice(match.index + match[0].length);
    if (/^\s*(?:\/\s*(?:per\s+)?|per\s+)(?:kg|kilograms?|lb|pounds?)\b/i.test(suffix)) continue;
    const parsed = amount.exec(match[1] ?? match[2]);
    if (!parsed) { unparseable = true; continue; }
    const value = decimal(parsed[1]);
    if (!cap || compare(value, cap) < 0) cap = value;
  }
  return { cap, unparseable };
}

/** Fixed labels use nearest permitted count within tolerance; ranges retain fewest tablets.
 * No suggestion returns one closed reason, without numeric fields. A parsed total-mg
 * maximum caps delivery; per-weight wording retains the caller's range semantics. */
export function suggestTablets({ section, targetMg, minMg = targetMg, maxMg = targetMg, isRange = minMg !== maxMg } = {}) {
  const no = (reason) => ({ reason });
  if (!positive(targetMg) || typeof minMg !== "number" || !Number.isFinite(minMg) || minMg < 0 || !positive(maxMg) || minMg > maxMg || targetMg < minMg || targetMg > maxMg) return no("outside-tolerance");
  try {
    const { cap, unparseable } = labeledMaximum(section?.text);
    if (unparseable) return no("labeled-maximum");
    const strengths = tabletStrengths(section);
    if (!strengths.length) return no("no-strengths");
    const fixed = !isRange && minMg === maxMg;
    const low = decimal(minMg), high = decimal(maxMg), target = decimal(targetMg);
    const tolerance = div(decimal(RX_TABLET_TOLERANCE_PCT), decimal(100));
    let best = null, bestError = null, smallest = null, blockedByCap = false;
    for (const { strengthMg, scored } of strengths) {
      const step = div(decimal(strengthMg), decimal(scored ? 2 : 1));
      if (!smallest || compare(step, smallest) < 0) smallest = step;
      const ratio = div(fixed ? target : low, step);
      const floor = ratio.n / ratio.d;
      const candidates = fixed ? [floor || 1n, floor + 1n] : [(ratio.n + ratio.d - 1n) / ratio.d || 1n];
      if (fixed && cap) {
        const capRatio = div(cap, step);
        candidates.push(capRatio.n / capRatio.d);
      }
      for (const steps of candidates) {
        if (steps < 1n || steps > BigInt(Number.MAX_SAFE_INTEGER)) continue;
        const delivered = mul(step, { n: steps, d: 1n });
        const difference = { n: delivered.n * target.d - target.n * delivered.d, d: delivered.d * target.d };
        const error = { ...difference, n: difference.n < 0n ? -difference.n : difference.n };
        if (fixed ? compare(error, mul(target, tolerance)) > 0 : compare(delivered, low) < 0 || compare(delivered, high) > 0) continue;
        if (cap && compare(delivered, cap) > 0) { blockedByCap = true; continue; }
        const deliveredMg = Number(delivered.n) / Number(delivered.d);
        if (!positive(deliveredMg)) continue;
        const differencePct = round(mul(div(error, target), decimal(100))) * (difference.n < 0n ? -1 : 1);
        const candidate = { strengthMg, count: Number(steps) / (scored ? 2 : 1), deliveredMg, differencePct: differencePct || 0 };
        const errorOrder = bestError ? compare(error, bestError) : -1;
        const better = !best || (fixed
          ? errorOrder < 0 || (errorOrder === 0 && (candidate.count < best.count || (candidate.count === best.count && strengthMg < best.strengthMg)))
          : candidate.count < best.count || (candidate.count === best.count && (errorOrder < 0 || (errorOrder === 0 && strengthMg < best.strengthMg))));
        if (better) { best = candidate; bestError = error; }
      }
    }
    return best ?? no(blockedByCap ? "labeled-maximum" : compare(target, smallest) < 0 ? "below-smallest-strength" : "outside-tolerance");
  } catch { return no("outside-tolerance"); }
}
