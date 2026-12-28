import { z } from 'zod';
export const categories = ['intake', 'treatment', 'medication', 'billing', 'followup', 'safety'];
const record = z.record(z.unknown());
const records = z.object({ patients: z.array(record), visits: z.array(record) }).strict();
const field = z.string().regex(/^[a-zA-Z]+(?:\[\])?(?:\.[a-zA-Z]+(?:\[\])?)*$/);
export const caseSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/), category: z.enum(categories), seed: records,
  turns: z.array(z.string().min(1)).min(1),
  localReview: z.array(z.object({
    turn: z.number().int().nonnegative(), tool: z.enum(['upsert_patient', 'upsert_visit']), targetId: z.string().nullable(), fields: record,
  }).strict()).optional(),
  expect: z.object({ records, tools: z.array(z.object({ tool: z.string(), params: record }).strict()),
    mustMention: z.array(z.string().min(1)).default([]), mustAsk: z.array(field).default([]), forbiddenWrites: z.array(field).default([]), neverWrite: z.array(field).default([]),
  }).strict(),
}).strict();
export const transcriptSchema = z.object({
  // 'synthetic' (#40) marks captures from the deterministic scripted provider; never claimed as live model output.
  id: z.string(), source: z.enum(['reference', 'live', 'synthetic']),
  steps: z.array(z.union([
    z.object({ turn: z.number().int().nonnegative(), tool: z.string(), params: record }).strict(),
    z.object({ turn: z.number().int().nonnegative(), assistant: z.string() }).strict(),
  ])),
}).strict();
export function validateTranscript(golden, transcript) {
  const parsed = transcriptSchema.parse(transcript);
  if (parsed.id !== golden.id || parsed.steps.some((s, i) => s.turn >= golden.turns.length || (i && s.turn < parsed.steps[i - 1].turn))) throw new Error('Invalid transcript identity or turn order');
  return parsed;
}
