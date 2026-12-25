import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTHORITY_TX_METHODS, assertTransactionPort } from '../lib/storage/authorityPort.js';

test('DB-01 unit: the transaction boundary rejects each missing or non-callable operation', () => {
  const complete = Object.fromEntries(AUTHORITY_TX_METHODS.map(name => [name, async () => {}]));
  assert.equal(assertTransactionPort(complete), complete);
  for (const name of AUTHORITY_TX_METHODS) {
    assert.throws(() => assertTransactionPort({ ...complete, [name]: null }), new RegExp(`missing ${name}\\(\\)`));
  }
  assert.throws(() => assertTransactionPort(null), /missing/);
});
