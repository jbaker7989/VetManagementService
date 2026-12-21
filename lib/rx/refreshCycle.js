const CYCLE = /^\d{4}-(0[1-9]|1[0-2])$/;

function easternDate(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) throw Error('Invalid refresh date');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]));
}

export function cycleFor(date, explicit) {
  if (explicit !== undefined && explicit !== '') {
    if (!CYCLE.test(explicit)) throw Error('Cycle must be YYYY-MM with a valid month');
    return explicit;
  }
  const { year, month, day } = easternDate(date);
  return ['01', '07'].includes(month) && Number(day) <= 8 ? `${year}-${month}` : null;
}

export function isCycleDone({ cycle, mainCatalogVersion, openPrBranches = [] }) {
  if (!CYCLE.test(cycle ?? '')) return false;
  return (CYCLE.test(mainCatalogVersion ?? '') && mainCatalogVersion >= cycle)
    || openPrBranches.includes(`catalog/refresh-${cycle}`);
}

export function isLastRetry(date) {
  const { month, day } = easternDate(date);
  return ['01', '07'].includes(month) && day === '08';
}

export function failureIssue({ cycle, source, error, runUrl, existing }) {
  cycleFor(new Date(), cycle);
  return {
    action: existing ? 'comment' : 'open',
    title: `FDA catalog refresh ${cycle} failed`,
    body: `Priority: P1\n\nCycle: ${cycle}\nSource / failing stage: ${source}\n\nError:\n\n${error}\n\nActions run: ${runUrl}\n`,
  };
}
