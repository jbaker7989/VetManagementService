// The API returns at most 100 rows per protected list response (one durable audit
// scope) and advertises the next page in X-Next-Offset. collectPages follows every
// advertised page so the UI never shows a silently shortened clinic list.

export const MAX_PAGES = 1000;

const offsetFrom = (response) => {
  const raw = response.headers.get("X-Next-Offset");
  if (raw === null) return null;
  if (!/^(0|[1-9][0-9]{0,8})$/.test(raw)) throw new Error("Invalid next page offset");
  return Number(raw);
};

async function rowsOf(response) {
  if (!response.ok) throw new Error("Loading a page of results failed");
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Expected a list of results");
  return rows;
}

// first: the already-fetched first Response; fetchPage(offset) -> Promise<Response>.
export async function collectPages(first, fetchPage) {
  const all = [...await rowsOf(first)];
  let response = first;
  let next = offsetFrom(response);
  let previous = 0;
  for (let pages = 1; next !== null; pages++) {
    if (next <= previous) throw new Error("Next page offset did not advance");
    if (pages >= MAX_PAGES) throw new Error("Too many pages of results");
    previous = next;
    response = await fetchPage(next);
    all.push(...await rowsOf(response));
    next = offsetFrom(response);
  }
  const total = response.headers.get("X-Total-Count");
  if (total !== null && all.length < Number(total)) throw new Error("Results were incomplete; reload to try again");
  return all;
}

export const withOffset = (url, offset) => `${url}${url.includes("?") ? "&" : "?"}offset=${encodeURIComponent(offset)}`;
