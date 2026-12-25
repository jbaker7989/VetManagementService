// MA-18: the clinic's price list. Code reads prices from here; no agent ever sees or sets one.
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { isWholeCents } from "../billing.js";

const DEFAULT = new URL("../../agent-home/fee-schedule.json", import.meta.url);
const schema = z.array(z.object({
  code: z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,31}$/), description: z.string().trim().min(1).max(150),
  type: z.enum(["vet-fee", "medication", "procedure", "other"]), price: z.number().nonnegative().refine(isWholeCents, "price must be in whole cents"),
}).strict()).refine((fees) => new Set(fees.map((fee) => fee.code)).size === fees.length, "fee codes must be unique");

export async function readFeeSchedule(file = DEFAULT) {
  return schema.parse(JSON.parse(await readFile(file, "utf8")));
}
