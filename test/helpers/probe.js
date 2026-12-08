import { get } from "node:http";

export function probe(port) {
  return new Promise((resolve, reject) => {
    const req = get({
      hostname: "127.0.0.1",
      port,
      path: "/health",
      headers: { Host: "127.0.0.1:3000" },
      signal: AbortSignal.timeout(5000),
    }, async (res) => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, json: () => JSON.parse(Buffer.concat(chunks)) });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}
