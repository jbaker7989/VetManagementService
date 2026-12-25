import { isIP } from "node:net";

// Keep the accepted deployment vocabulary narrower than Express's trust parser.
// In particular, never accept boolean trust or arbitrary named subnet aliases.
export function resolveTrustProxy(env = process.env) {
  const value = env.TRUST_PROXY;
  if (value === undefined) return false;
  if (typeof value === "string") {
    if (/^[1-5]$/.test(value)) return Number(value);
    if (value === "loopback") return value;
    const subnets = value.split(",").map(part => part.trim());
    if (subnets.every(subnet => {
      const match = /^([^/]+)\/(0|[1-9][0-9]{0,2})$/.exec(subnet);
      if (!match || match[1].includes("%")) return false;
      const family = isIP(match[1]);
      return family !== 0 && Number(match[2]) <= (family === 4 ? 32 : 128);
    })) {
      // Express's proxy-addr parser rejects /0; two /1s describe the same CIDR.
      return subnets.flatMap(subnet => {
        if (!subnet.endsWith("/0")) return [subnet];
        return isIP(subnet.split("/")[0]) === 4
          ? ["0.0.0.0/1", "128.0.0.0/1"] : ["::/1", "8000::/1"];
      });
    }
  }
  throw new Error("TRUST_PROXY must be unset, a hop count from 1 to 5, loopback, or a comma-separated list of IPv4/IPv6 CIDRs");
}
