// A minimal text-only DOM, enough for public/rx.js renderRecommendation, so a Node test can read what the Ask Rx
// card prints without a browser. It supports only textContent, className, append and attributes.
class FakeNode {
  constructor(tag, text = "") { this.tag = tag; this.children = []; this.text = text; this.className = ""; this.attributes = {}; }
  set textContent(value) { this.children = []; this.text = String(value); }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(""); }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener() {}
  findAll(className) { return [...(this.className.split(" ").includes(className) ? [this] : []), ...this.children.flatMap((child) => child.findAll?.(className) ?? [])]; }
}

/** Renders the recommendation with the shipped card code; returns the card text and each dose line. */
export async function renderRxCardText(recommendation) {
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => new FakeNode(tag), createTextNode: (text) => new FakeNode("#text", text) };
  try {
    const { renderRecommendation } = await import("../../public/rx.js");
    const card = renderRecommendation(recommendation);
    return { text: card.textContent, doseLines: card.findAll("rx-dose").map((node) => node.textContent) };
  } finally {
    if (previous === undefined) delete globalThis.document; else globalThis.document = previous;
  }
}
