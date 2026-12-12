// #18 manifest authenticity: Ed25519 signatures over the canonical batch hash. The runtime holds the private
// key; verifiers and restore operators need only the public key. Trust limits are documented in the runbook:
// a holder of the signing key can sign NEW batches, but cannot replace provider-locked versions.
import crypto from "node:crypto";

const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

export function generateSigningKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
  };
}

export function createSigner({ privateKeyPem, keyId }) {
  if (!KEY_ID.test(keyId ?? "")) throw new TypeError("Invalid signing key id");
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new TypeError("Signing key must be Ed25519");
  return Object.freeze({
    keyId,
    sign: (batchHash) => ({ alg: "ed25519", keyId, value: crypto.sign(null, Buffer.from(batchHash, "utf8"), key).toString("base64") }),
  });
}

export function verifySignature(publicKeyPem, batchHash, signature) {
  try {
    if (!signature || signature.alg !== "ed25519" || typeof signature.value !== "string") return false;
    const key = crypto.createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== "ed25519") return false;
    return crypto.verify(null, Buffer.from(batchHash, "utf8"), key, Buffer.from(signature.value, "base64"));
  } catch {
    return false;
  }
}
