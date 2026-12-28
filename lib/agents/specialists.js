// MA-18..MA-21: the draft-only specialists. Each one has
//   fields    the visit fields its draft is based on; a change to any of them makes a waiting draft stale
//   prepare   builds the minimum input the model may see, or finishes ({ draft }) or declines ({ skip }) without a model
//   validate  turns the model's JSON into a visit change. Code owns prices, dates, medication lines and red flags.
// Nothing here saves or sends: every result is a proposal that waits for staff.
import { z } from "zod";
import { currentDrugCatalog } from "../rx/drugCatalog.js";
import { drugNameIndex, namedDrugs } from "../rx/drugNames.js";
import { costsError, isCategorized } from "../billing.js";
import { currentMedications } from "../prescriptionHistory.js";

const prose = (max) => z.string().trim().min(1).max(max);
const issues = (error) => error.issues.map((issue) => `${issue.path.join(".") || "response"}: ${issue.message}`);
const firstName = (name) => String(name ?? "").trim().split(/\s+/)[0] || null;
const LINK = /https?:|www\.|\b[a-z0-9-]+\.(?:com|net|org|test|io|co)\b|@/i;
const DOSE = /\d\s*(?:mg|mcg|µg|ml|iu|g|tablets?|capsules?|drops?)\b/i;
// Rebuilt when the active catalog version changes (#138).
let indexed = {};
const drugsIn = (text) => {
  const catalog = currentDrugCatalog();
  if (indexed.catalog !== catalog) indexed = { catalog, names: drugNameIndex(catalog) };
  return namedDrugs(text, indexed.names);
};

function textErrors(fields, { record = "", dose = true } = {}) {
  const errors = [];
  const knownNumbers = new Set(record.match(/\d+(?:\.\d+)?/g) ?? []);
  const knownDrugs = drugsIn(record);
  for (const [key, text] of Object.entries(fields)) {
    if (LINK.test(text)) errors.push(`${key}: links and addresses are not permitted`);
    if (dose && DOSE.test(text)) errors.push(`${key}: do not state doses; code adds the medication lines`);
    for (const number of text.match(/\d+(?:\.\d+)?/g) ?? []) if (!knownNumbers.has(number)) errors.push(`${key}: the number ${number} is not in the record`);
    for (const drug of drugsIn(text)) if (!knownDrugs.has(drug)) errors.push(`${key}: ${drug} is not in the record`);
  }
  return errors;
}
const clinicalText = (visit) => [visit.reasonForVisit, visit.diagnosis, visit.followUp?.reason, ...(visit.treatmentLog ?? []).map((entry) => entry.note),
  ...(visit.medications ?? []).flatMap((entry) => [entry.name, entry.instructions])].filter(Boolean).join("\n");
const treatments = (visit) => (visit.treatmentLog ?? []).map((entry, n) => ({ source: `treatment:${n}`, text: entry.note }));
const medications = (visit) => (visit.medications ?? []).map((entry, n) => ({ source: `medication:${n}`, text: entry.name }));

// --- MA-18 ---------------------------------------------------------------------------------------------------
const billSchema = z.object({
  lines: z.array(z.object({ code: z.string().max(32), quantity: z.number().int().min(1).max(99), source: z.string().max(32) }).strict()).max(40),
  unmatched: z.array(z.string().max(32)).max(50),
}).strict();
const bill = {
  fields: ["treatmentLog", "medications", "costs"],
  prepare({ visit, fees }) {
    const existing = visit.costs ?? [];
    if (!isCategorized(existing)) return { skip: "legacy_bill" }; // brain.md: staff categorize untyped bills, agents never guess
    const services = [...treatments(visit), ...medications(visit)];
    if (!services.length) return { skip: "nothing_to_bill" };
    return { input: { services, alreadyBilled: existing.filter((line) => line.type !== "office-charge").map((line) => line.item),
      feeSchedule: fees.map(({ code, description, type }) => ({ code, description, type })) } };
  },
  validate(output, { visit, fees }) {
    const parsed = billSchema.safeParse(output);
    if (!parsed.success) return { errors: issues(parsed.error) };
    const byCode = new Map(fees.map((fee) => [fee.code, fee]));
    const services = new Map([...treatments(visit), ...medications(visit)].map(({ source, text }) => [source, text]));
    const errors = [];
    const seen = new Set();
    const lines = [];
    for (const { code, quantity, source } of parsed.data.lines) {
      const fee = byCode.get(code);
      if (!fee) errors.push(`code ${code} is not in the fee schedule`);
      if (!services.has(source)) errors.push(`source ${source} is not in the visit`);
      if (seen.has(`${code} ${source}`)) errors.push(`${code} is billed twice for ${source}`);
      seen.add(`${code} ${source}`);
      if (fee) lines.push({ item: quantity > 1 ? `${fee.description} × ${quantity}` : fee.description, amount: Math.round(fee.price * 100) * quantity / 100, type: fee.type });
    }
    for (const source of parsed.data.unmatched) if (!services.has(source)) errors.push(`source ${source} is not in the visit`);
    const costs = [...(visit.costs ?? []).filter((line) => line.type !== "office-charge"), ...lines];
    const problem = costsError(costs);
    if (problem) errors.push(problem);
    if (errors.length) return { errors };
    // Code, not the model, reports what was left out, so a forgotten service is always visible to staff.
    const billed = new Set(parsed.data.lines.map((line) => line.source));
    const missing = [...services].filter(([source]) => !billed.has(source) || parsed.data.unmatched.includes(source)).map(([, text]) => `Not billed or no matching fee, check by hand: ${text}`);
    return { errors, params: { costs }, notes: missing };
  },
};

// --- MA-19 ---------------------------------------------------------------------------------------------------
const summarySchema = z.object({ reason: prose(400), findings: prose(600), treatment: prose(600), whenToCall: prose(400) }).strict();
const summary = {
  fields: ["reasonForVisit", "diagnosis", "treatmentLog", "medications", "visitSummary"],
  prepare({ visit, patient }) {
    if (!(visit.treatmentLog ?? []).length && !visit.diagnosis) return { skip: "nothing_to_summarise" };
    return { input: { petName: patient.name, species: patient.species, reasonForVisit: visit.reasonForVisit, diagnosis: visit.diagnosis ?? null,
      treatmentNotes: treatments(visit).map((entry) => entry.text), medicationNames: medications(visit).map((entry) => entry.text) } };
  },
  validate(output, { visit, patient }) {
    const parsed = summarySchema.safeParse(output);
    if (!parsed.success) return { errors: issues(parsed.error) };
    const errors = textErrors(parsed.data, { record: `${clinicalText(visit)}\n${patient.name ?? ""}` });
    for (const [key, text] of Object.entries(parsed.data)) {
      const sentences = text.split(/[.!?]+\s*/).filter(Boolean);
      if (text.split(/\s+/).length / sentences.length > 25) errors.push(`${key}: use shorter sentences`);
    }
    if (errors.length) return { errors };
    return { errors, params: { visitSummary: { ...parsed.data,
      // #196: the owner summary lists only current prescriptions, never voided or superseded ones.
      medications: currentMedications(visit).map((m) => `${m.name}: ${[m.dosage, m.frequency, m.route].filter(Boolean).join(", ")}. ${m.instructions ?? ""}`.trim()) } } };
  },
};

// --- MA-20 ---------------------------------------------------------------------------------------------------
const messageSchema = z.object({ message: prose(400) }).strict();
const recheckSchema = z.object({ recheckDays: z.number().int().min(1).max(365), reasoning: prose(300) }).strict();
const longDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const reminder = {
  fields: ["followUp", "ownerReminder"],
  prepare({ visit, patient }) {
    const common = { petName: patient.name, species: patient.species, reason: visit.followUp?.reason ?? null };
    if (!visit.followUp?.scheduled) return { skip: "no_follow_up" };
    if (visit.followUp.date) return { input: { task: "message", ownerFirstName: firstName(patient.owner?.name), ...common } };
    return { input: { task: "recheck", diagnosis: visit.diagnosis ?? null, ...common } };
  },
  validate(output, { visit, patient, location, now = Date.now() }) {
    if (!visit.followUp?.date) {
      const parsed = recheckSchema.safeParse(output);
      if (!parsed.success) return { errors: issues(parsed.error) };
      const errors = textErrors({ reasoning: parsed.data.reasoning }, { record: `${clinicalText(visit)} ${parsed.data.recheckDays}` });
      if (errors.length) return { errors };
      const date = new Date(now + parsed.data.recheckDays * 86_400_000).toISOString();
      return { errors, params: { followUp: { date } }, notes: [`Suggested recheck in ${parsed.data.recheckDays} days (${longDate(date)}), for staff to accept or change: ${parsed.data.reasoning}`] };
    }
    const parsed = messageSchema.safeParse(output);
    if (!parsed.success) return { errors: issues(parsed.error) };
    const { message } = parsed.data;
    const errors = textErrors({ message }, { record: `${visit.followUp.reason ?? ""} ${patient.name ?? ""}` });
    if (message.split("{date}").length !== 2) errors.push("message: use {date} exactly once; code fills it in");
    if (/\{(?!date\}|location\})/.test(message)) errors.push("message: only {date} and {location} are filled in");
    if (/[$€£]|\bprices?\b|\bcosts?\b/i.test(message)) errors.push("message: prices are not permitted");
    if (patient.name && !message.includes(patient.name)) errors.push("message: name the pet");
    if (message.includes("{location}") && !location) errors.push("message: the clinic location is not configured, leave {location} out");
    if (errors.length) return { errors };
    return { errors, params: { ownerReminder: { message: message.replace("{date}", longDate(visit.followUp.date)).replaceAll("{location}", location ?? ""), forDate: visit.followUp.date } },
      notes: ["Approving saves this message on the visit. It is not sent."] };
  },
};

// --- MA-21 ---------------------------------------------------------------------------------------------------
// Deliberately over-inclusive: "no seizures" also raises it, because a false alarm costs a glance and a miss costs a life.
// A starting list that the medical director must review.
const RED_FLAGS = [
  ["breathing difficulty", /(?:not|n't|stopped|trouble|difficulty|struggl\w*|labou?red|hard time) (?:\w+ )?breath|chok(?:ing|ed)|gasping|blue (?:gums|tongue)/i],
  ["seizure", /seizur|convuls|fitting\b/i],
  ["collapse", /collaps|unconscious|unresponsive|passed out|can(?:'|no)?t (?:stand|get up)/i],
  ["possible poisoning", /poison|toxi[cn]|antifreeze|chocolate|xylitol|\b(?:lily|lilies|grapes?|raisins?)\b|rat bait|overdos/i],
  ["heavy bleeding", /bleeding (?:heavily|a lot|badly|won't stop)|(?:heavy|severe|uncontrolled) bleeding|h(?:a)?emorrhag/i],
  ["possible bloat", /bloat|(?:swollen|distended|hard) (?:belly|abdomen|stomach)|(?:retching|trying to vomit).*(?:nothing|unproductive)/i],
  ["possible urinary blockage", /(?:can(?:'|no)?t|unable to|not able to|straining (?:to|and can't)) (?:pee|urinat|pass urine)|blocked (?:bladder|cat)/i],
  ["major trauma", /hit by (?:a )?(?:car|truck|vehicle)|fell from|attacked by|gunshot|impaled/i],
  ["birth emergency", /(?:labou?r|whelping|giving birth).*(?:stuck|hours|stopped)|prolapse/i],
  ["eye injury", /eye (?:popped|out of|hanging)|proptos/i],
  ["heat stroke", /heat ?stroke|overheat/i],
];
export const redFlags = (text) => RED_FLAGS.filter(([, pattern]) => pattern.test(String(text ?? "").replace(/[’]/g, "'"))).map(([name]) => name);
const triageSchema = z.object({ level: z.enum(["emergency", "urgent", "soon", "routine"]), specialty: z.string().max(200).nullable(), quote: prose(300), reasons: prose(300) }).strict();
const triage = {
  fields: ["reasonForVisit", "triage"],
  prepare({ visit, patient, specialties }) {
    if (!visit.reasonForVisit?.trim()) return { skip: "no_complaint" };
    const flags = redFlags(visit.reasonForVisit);
    if (flags.length) return { draft: { params: { triage: { level: "emergency", specialty: null, reasons: `Red flag in the complaint: ${flags.join(", ")}`, decidedBy: "code" } }, notes: ["EMERGENCY red flag. See this patient now; do not wait for this approval."] } };
    return { input: { species: patient.species, breed: patient.breed ?? null, approximateAge: patient.approximateAge ?? null, dateOfBirth: patient.dateOfBirth ?? null, complaint: visit.reasonForVisit, specialties } };
  },
  validate(output, { visit, specialties, modelInput }) {
    const parsed = triageSchema.safeParse(output);
    if (!parsed.success) return { errors: issues(parsed.error) };
    const { level, specialty, quote, reasons } = parsed.data;
    const errors = textErrors({ reasons }, { record: visit.reasonForVisit });
    if (specialty !== null && !specialties.includes(specialty)) errors.push("specialty: choose one from the list or null");
    if (!(modelInput?.complaint ?? visit.reasonForVisit).includes(quote)) errors.push("quote: copy the words from the complaint exactly");
    if (/\bdiagnos/i.test(reasons)) errors.push("reasons: do not diagnose");
    if (errors.length) return { errors };
    return { errors, params: { triage: { level, specialty, reasons: `"${quote}" ${reasons}`, decidedBy: "agent" } }, notes: ["A suggestion from the complaint only. Staff decide the urgency."] };
  },
};

export const SPECIALISTS = Object.freeze({ "bill-draft": bill, "visit-summary": summary, "owner-reminder": reminder, triage });
