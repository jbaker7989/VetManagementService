import { readFile } from "node:fs/promises";
import { certificateExpiryFromPem } from "./opsProbe.js";

const CERTIFICATE_FILES = Object.freeze({ tls: "VET_TLS_CERT_FILE", oidc: "VET_OIDC_CERT_FILE" });

export async function collectCredentialExpiry({ clients, env, now = Date.now }) {
  const certificates = await Promise.all(Object.entries(CERTIFICATE_FILES).map(async ([id, variable]) => {
    if (!env[variable]) return null;
    try {
      return { id, expiry: certificateExpiryFromPem(await readFile(env[variable], "utf8")) };
    } catch {
      // The OBS-03 external probe can monitor certificate availability independently.
      return null;
    }
  }));
  const at = now();
  const samples = [];
  // Slots follow validated configuration order. Client identities and digests never reach the scrape.
  for (const [position, { exp }] of clients.entries()) {
    if (exp !== undefined) samples.push({ labels: { kind: "machine_token", id: String(position + 1) }, value: (exp * 1000 - at) / 1000 });
  }
  for (const certificate of certificates) {
    if (certificate) samples.push({ labels: { kind: "certificate", id: certificate.id }, value: (certificate.expiry - at) / 1000 });
  }
  return { name: "vet_credential_expiry_seconds", type: "gauge", help: "Seconds until a configured credential or certificate expires.", samples };
}
