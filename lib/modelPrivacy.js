const patterns = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  [/(?<![\p{L}\p{N}])(?:\+?\d{1,3}[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?:[ .-]?(?:x|ext\.?)\s*\d{1,6})?(?![\p{L}\p{N}])/giu, "[phone]"],
  [/(?<![\p{L}\p{N}])\+\d{1,3}(?:[ .-]\d{2,5}){2,4}(?![\p{L}\p{N}])/gu, "[phone]"],
  [/(?<![\p{L}\p{N}.])\d{3}[ -]\d{4}(?![\p{L}\p{N}]|\.\d)/gu, "[phone]"],
  [/\b\d{1,5}[ \t]+(?:[\p{L}\d][\p{L}\d'’-]*[ \t]+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Way|Lane|Ln|Drive|Dr|Boulevard|Blvd|Court|Ct|Place|Pl|Terrace|Close)\b/giu, "[address]"],
  [/(?:[$€£][ \t]*|\b(?:USD|EUR|GBP|CAD|AUD)[ \t]+)\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?[ \t]+(?:dollars?|euros?|pounds sterling|USD|EUR|GBP|CAD|AUD)\b/gi, "[price]"],
  [/(\b(?:amount|unitPrice|price|totalCost|cost|fee)\b["']?\s*[:=]\s*)-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\d.]|,\d|\s+(?:mg|mcg|g|kg|ml|IU|units?)\b)/gi, '$1"[price]"'],
  [/(\b(?:assignedVeterinarian|performedBy|prescribedBy|staffName)\b["']?\s*[:=]\s*)(["'])([^\r\n]*?)\2/gi, "$1$2[staff]$2"],
  [/\b(?:Dr|Doctor|Nurse|Technician)\.?[ \t]+\p{Lu}[\p{L}'’-]*(?:[ \t]+\p{Lu}[\p{L}'’-]*){0,3}\b/gu, "[staff]"],
  [/\b(?:Bearer\s+[\w.~+/-]+=*|(?:api[_-]?key|token|secret|password)\s*[:=]\s*\S+)/gi, "[credential]"],
];

function namesPattern(names) {
  const values = [...new Set(names.filter((name) => typeof name === "string" && name.trim().length > 1).map((name) => name.trim()))];
  values.sort((a, b) => b.length - a.length);
  return values.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${values.map((name) => RegExp.escape(name)).join("|")})(?![\\p{L}\\p{N}])`, "giu") : null;
}

function modelMasker({ staffNames = [], ownerNames = [] } = {}) {
  const staff = namesPattern(staffNames);
  const owners = namesPattern(ownerNames);
  return (value) => {
    if (typeof value !== "string") return value;
    let text = value;
    if (staff) text = text.replace(staff, "[staff]");
    if (owners) text = text.replace(owners, "[owner]");
    for (const [pattern, replacement] of patterns) text = text.replace(pattern, replacement);
    return text;
  };
}

export function redactModelText(text, options) {
  return modelMasker(options)(text);
}

// Redact values before JSON-encoding, including text in allowed nested fields.
export function redactModelValue(value, options) {
  const mask = modelMasker(options);
  function visit(entry) {
    if (Array.isArray(entry)) return entry.map(visit);
    if (entry && typeof entry === "object") return Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, visit(child)]));
    return mask(entry);
  }
  return visit(value);
}

export function visitNames(visit) {
  const entries = (value) => Array.isArray(value) ? value : [];
  return {
    staffNames: [visit?.assignedVeterinarian, ...entries(visit?.treatmentLog).map((entry) => entry?.performedBy),
      ...entries(visit?.medications).map((entry) => entry?.prescribedBy), ...entries(visit?.prescriptionCorrections).map((entry) => entry?.prescribedBy)],
    ownerNames: entries(visit?.medications).map((entry) => entry?.ownerName),
  };
}
