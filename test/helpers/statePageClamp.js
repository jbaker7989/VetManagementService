// #261 seam: caps every listState page of a real authority at `max` rows, as each adapter caps it at MAX_EVENT_PAGE
// (10,000), so a test can cross the page boundary with a handful of rows. Patches read/write in place, so a store
// already holding this authority sees it. methods limits the cap to read or write transactions. failOnPage(n) makes the n-th listState call of a transaction throw.
export function clampStatePages(authority, max, { failOnPage = null, methods = ["read", "write"], observe } = {}) {
  const wrap = (tx) => {
    let pages = 0;
    return new Proxy(tx, { get(target, key) {
      if (key !== "listState") return typeof target[key] === "function" ? target[key].bind(target) : target[key];
      return async (table, options = {}) => {
        pages += 1;
        if (failOnPage !== null && pages === failOnPage) throw new Error("injected page failure");
        const page = await target.listState(table, { ...options, limit: Math.min(options.limit ?? max, max) });
        observe?.(table, options, page);
        return page;
      };
    } });
  };
  for (const method of methods) {
    const real = authority[method].bind(authority);
    authority[method] = (work, ...rest) => real((tx) => work(wrap(tx)), ...rest);
  }
  return authority;
}
