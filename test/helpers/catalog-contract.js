import assert from 'node:assert/strict';
import { catalogAge, catalogResponse, readCatalogManifest } from '../../lib/rx/catalogAge.js';

// Preserve exact legacy envelope assertions while checking the additive age contract.
export function assertCatalogEnvelope(actual, expected, includeBlocked = false) {
  const { catalog, ...rest } = actual;
  assert.deepEqual(rest, expected);
  // #138: a process whose active database catalog is not yet known (storage not ready) reports no catalog, and only
  // on an unavailable answer. Every ready answer carries the exact active catalog.
  if (catalog === null && rest.status === "unavailable") return;
  const age = catalogAge({ manifest: readCatalogManifest(), now: () => Date.now() });
  assert.deepEqual(catalog, includeBlocked === true ? age : catalogResponse(age));
}
