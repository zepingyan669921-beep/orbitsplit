import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSplit, stroopsToXlm, xlmToStroops } from '../src/orbitsplit.js';

test('xlm <-> stroops round trip is exact', () => {
  for (const xlm of ['0.0000001', '0.01', '10', '10.5', '1234.5678901']) {
    assert.equal(stroopsToXlm(xlmToStroops(xlm)), xlm);
  }
});

test('split parts sum exactly to the total, remainder to largest share', () => {
  // 100 stroops split in thirds: 33/33/33 + 1 remainder to a largest share.
  const plan = planSplit(100n, [
    { account: 'A', bps: 3334, label: 'a' },
    { account: 'B', bps: 3333, label: 'b' },
    { account: 'C', bps: 3333, label: 'c' },
  ]);
  assert.equal(plan.reduce((a, p) => a + p.stroops, 0n), 100n);
  assert.equal(plan[0].stroops, 34n);
});

test('70/25/5 split of 10 XLM', () => {
  const plan = planSplit(xlmToStroops('10'), [
    { account: 'A', bps: 7000 },
    { account: 'B', bps: 2500 },
    { account: 'C', bps: 500 },
  ]);
  assert.deepEqual(plan.map((p) => stroopsToXlm(p.stroops)), ['7', '2.5', '0.5']);
});

test('rejects shares that do not sum to 10000 bps', () => {
  assert.throws(() => planSplit(1000n, [{ account: 'A', bps: 9999 }]), /10000/);
});

test('rejects a share that rounds to zero', () => {
  assert.throws(
    () =>
      planSplit(10n, [
        { account: 'A', bps: 9999 },
        { account: 'B', bps: 1 },
      ]),
    /rounds to zero/,
  );
});
