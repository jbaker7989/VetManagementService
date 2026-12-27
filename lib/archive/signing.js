// #18 manifest authenticity: Ed25519 signatures over the canonical batch hash. The runtime holds the private
// key; verifiers and restore operators need only the public key. Trust limits are documented in the runbook:
// a holder of the signing key can sign NEW batches, but cannot replace provider-locked versions.
import crypto from "node:crypto";

export const SIGNING_KEY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

export function readVerificationKey(pem) {
  if (typeof pem !== "string" || !/^-----BEGIN PUBLIC KEY-----\r?\n[\s\S]+\r?\n-----END PUBLIC KEY-----$/.test(pem.trim())) {
    throw new TypeError("Verification key must be a public PEM");
  }
  const key = crypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") throw new TypeError("Verification key must be Ed25519");
  return key;
}

export function generateSigningKeyPair() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }),
  };
}

export function createSigner({ privateKeyPem, keyId, expectedPublicKey }) {
  if (typeof keyId !== "string" || !SIGNING_KEY_ID.test(keyId)) throw new TypeError("Invalid signing key id");
  const key = crypto.createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new TypeError("Signing key must be Ed25519");
  if (expectedPublicKey && !crypto.createPublicKey(key).equals(expectedPublicKey)) throw new TypeError("Signing and verification keys do not match");
  return Object.freeze({
    keyId,
    sign: (batchHash) => ({ alg: "ed25519", keyId, value: crypto.sign(null, Buffer.from(batchHash, "utf8"), key).toString("base64") }),
  });
}

export function verifySignature(publicKey, batchHash, signature) {
  try {
    if (!signature || signature.alg !== "ed25519" || typeof signature.value !== "string") return false;
    const key = publicKey instanceof crypto.KeyObject ? publicKey : readVerificationKey(publicKey);
    if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") return false;
    return crypto.verify(null, Buffer.from(batchHash, "utf8"), key, Buffer.from(signature.value, "base64"));
  } catch {
    return false;
  }
}

export function signatureProblem({ keyring, publicKeyPem }, batchHash, signature) {
  const id = signature?.keyId;
  if (id === undefined) return "signature_key_missing";
  if (typeof id !== "string" || !SIGNING_KEY_ID.test(id)) return "signature_key_invalid";
  const key = keyring === undefined ? publicKeyPem : keyring.get(id);
  if (key === undefined) return "signature_key_unknown";
  return verifySignature(key, batchHash, signature) ? null : "signature_invalid";
}
