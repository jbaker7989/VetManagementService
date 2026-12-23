const count = (value) => Number.isSafeInteger(value) && value >= 0;

export function evaluateGates(diff, { minDrugs = 500, maxRemovalPercent = 5 } = {}) {
  if (!count(minDrugs) || minDrugs === 0 || !Number.isFinite(maxRemovalPercent) || maxRemovalPercent < 0) {
    throw Error('Invalid catalog gate thresholds');
  }
  const totals = diff?.totals;
  const validRemoval = count(totals?.old) && totals.old > 0
    && count(totals?.removed) && count(totals?.withdrawn)
    && totals.removed + totals.withdrawn <= totals.old;
  const percent = validRemoval ? (totals.removed + totals.withdrawn) / totals.old * 100 : null;
  const disagreements = diff?.sourceDisagreements;
  const importers = diff?.importers;
  const disabled = importers && typeof importers === 'object' && !Array.isArray(importers)
    ? Object.entries(importers).filter(([, value]) => value?.status !== undefined && value.status !== 'ok') : [];
  const validImporters = importers && typeof importers === 'object' && !Array.isArray(importers)
    && importers.greenBook && importers.ecfr
    && Object.values(importers).every((value) => count(value?.unparseable) && count(value?.unparseableThreshold));
  const over = validImporters && Object.values(importers).some((value) => value.unparseable > value.unparseableThreshold);
  const gates = [
    { id: 'large-removal', tripped: !validRemoval || percent > maxRemovalPercent,
      reason: validRemoval ? `${percent.toFixed(2)}% removed or withdrawn; maximum ${maxRemovalPercent}%` : 'missing or invalid removal totals' },
    { id: 'count-floor', tripped: !count(totals?.new) || totals.new < minDrugs,
      reason: count(totals?.new) ? `${totals.new} drugs; minimum ${minDrugs}` : 'missing or invalid new count' },
    { id: 'source-disagreement', tripped: !Array.isArray(disagreements) || disagreements.length > 0 || disabled.length > 0,
      reason: disagreements === undefined ? 'missing from diff' : !Array.isArray(disagreements) ? 'invalid sourceDisagreements'
        : disabled.length ? disabled.map(([name, value]) => `${name === 'greenBook' ? 'Green Book' : name} cross-check disabled: ${value.reason || value.status}`).join('; ')
          : `${disagreements.length} source disagreements` },
    { id: 'unparseable-rows', tripped: !validImporters || over,
      reason: importers === undefined ? 'missing from diff' : !validImporters ? 'missing or invalid importer counts/thresholds'
        : Object.entries(importers).map(([name, value]) => `${name}: ${value.unparseable} unparseable; threshold ${value.unparseableThreshold}`).join('; ') },
  ];
  return { pass: gates.every((gate) => !gate.tripped), gates };
}

export function renderGateReport({ pass, gates }) {
  const escape = (value) => String(value).replace(/[&<>|`*_[\]\\]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/[\r\n]/g, ' ');
  return ['## Catalog safety gates', '', `Result: **${pass ? 'PASS' : 'REVIEW REQUIRED'}**`, '',
    '| Gate | Result | Reason |', '| --- | --- | --- |',
    ...gates.map((gate) => `| ${gate.id} | ${gate.tripped ? 'TRIPPED' : 'PASS'} | ${escape(gate.reason)} |`), '',
  ].join('\n');
}
