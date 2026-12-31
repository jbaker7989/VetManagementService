import { JOBS_TABLE } from "../../lib/agents/jobRecords.js";

export const CAP = 10_000;

export async function seedBacklog(authority, count = CAP) {
  return authority.write(async (tx) => {
    const at = await tx.now();
    const rows = Array.from({ length: count }, (_, index) => ({
      id: `backlog-${index}`, owner: "open", expiresAt: at + 172_800_000,
      data: {
        visitId: `backlog-visit-${index}`, agentId: "bill-draft", event: "visit.closed",
        status: ["held", "queued", "deferred"][index % 3], queuedAt: at, nextAt: at + 3_600_000, attempts: 0,
      },
    }));
    for (const row of rows) await tx.putState(JOBS_TABLE, row);
    return rows;
  });
}

export function readBacklog(authority) {
  return authority.read(async (tx) => {
    const rows = [];
    let afterSeq = 0;
    for (;;) {
      const page = await tx.listState(JOBS_TABLE, { afterSeq, limit: CAP });
      if (!page.length) return rows;
      for (const { seq, ...row } of page) if (row.id.startsWith("backlog-")) rows.push(row);
      afterSeq = page.at(-1).seq;
    }
  });
}
