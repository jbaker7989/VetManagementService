// #136 e2e fake of the `pg` driver: a Pool that records its options and announces when it is drained.
import { writeSync } from "node:fs";

export class Pool {
  constructor(options) {
    this.options = options;
    this.ending = false;
    this.ended = false;
    writeSync(1, `fake-pg: pool max=${options.max} statement_timeout=${options.statement_timeout} ssl=${JSON.stringify(options.ssl ?? null)}\n`);
  }
  on() { return this; }
  async end() {
    if (this.ending) throw new Error("Called end on pool more than once");
    this.ending = true;
    this.ended = true;
    writeSync(1, "fake-pg: pool drained\n");
  }
}
export default { Pool };
