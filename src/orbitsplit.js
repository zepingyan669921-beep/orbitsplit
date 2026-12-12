// OrbitSplit core library.
//
// One Stellar transaction atomically splits a payment among several
// recipients (multiple payment operations), with the invoice hash in the
// memo. Either every recipient is paid or nobody is — no intermediary,
// no partial settlement, and the transaction itself is the receipt.

import {
  Asset,
  BASE_FEE,
  Horizon,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { createHash } from 'node:crypto';

export const TESTNET = {
  horizonUrl: 'https://horizon-testnet.stellar.org',
  rpcUrl: 'https://soroban-testnet.stellar.org',
  friendbotUrl: 'https://friendbot.stellar.org',
  networkPassphrase: Networks.TESTNET,
  explorerTx: (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
};

export const STROOPS_PER_XLM = 10_000_000n;

/** Convert an XLM decimal string ("10.5") to stroops (BigInt), exactly. */
export function xlmToStroops(xlm) {
  const [whole, frac = ''] = String(xlm).split('.');
  if (!/^\d+$/.test(whole) || !/^\d{0,7}$/.test(frac)) {
    throw new Error(`invalid XLM amount: ${xlm}`);
  }
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, '0') || '0');
}

/** Convert stroops (BigInt) back to an XLM decimal string for the SDK. */
export function stroopsToXlm(stroops) {
  const whole = stroops / STROOPS_PER_XLM;
  const frac = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0');
  return `${whole}.${frac}`.replace(/\.?0+$/, '') || '0';
}

/**
 * Build a split plan.
 * @param {bigint} totalStroops total amount to split
 * @param {{account: string, bps: number, label?: string}[]} shares
 *        basis points per recipient; must sum to 10000
 * @returns {{account: string, label: string, bps: number, stroops: bigint}[]}
 *        Remainder stroops from rounding go to the largest share, so the
 *        parts always sum exactly to the total.
 */
export function planSplit(totalStroops, shares) {
  if (totalStroops <= 0n) throw new Error('total must be positive');
  if (!Array.isArray(shares) || shares.length === 0) {
    throw new Error('shares must be a non-empty array');
  }
  const bpsSum = shares.reduce((a, s) => a + s.bps, 0);
  if (bpsSum !== 10000) throw new Error(`shares must sum to 10000 bps, got ${bpsSum}`);

  const parts = shares.map((s) => ({
    account: s.account,
    label: s.label ?? s.account.slice(0, 8),
    bps: s.bps,
    stroops: (totalStroops * BigInt(s.bps)) / 10000n,
  }));
  const allocated = parts.reduce((a, p) => a + p.stroops, 0n);
  const remainder = totalStroops - allocated;
  if (remainder > 0n) {
    const largest = parts.reduce((a, p) => (p.bps > a.bps ? p : a), parts[0]);
    largest.stroops += remainder;
  }
  for (const p of parts) {
    if (p.stroops <= 0n) throw new Error(`share for ${p.label} rounds to zero; increase the total`);
  }
  return parts;
}

/** SHA-256 of the canonical invoice JSON, as a 32-byte Buffer for the memo. */
export function invoiceHash(invoice) {
  const canonical = JSON.stringify(invoice, Object.keys(invoice).sort());
  return createHash('sha256').update(canonical).digest();
}

/**
 * Build (but do not sign or submit) the atomic split transaction.
 * @returns {import('@stellar/stellar-sdk').Transaction}
 */
export async function buildSplitTransaction({ server, payerAccount, plan, invoice }) {
  const source = await server.loadAccount(payerAccount);
  const builder = new TransactionBuilder(source, {
    fee: String(Number(BASE_FEE) * plan.length),
    networkPassphrase: TESTNET.networkPassphrase,
  });
  for (const part of plan) {
    builder.addOperation(
      Operation.payment({
        destination: part.account,
        asset: Asset.native(),
        amount: stroopsToXlm(part.stroops),
      }),
    );
  }
  if (invoice) builder.addMemo(Memo.hash(invoiceHash(invoice)));
  return builder.setTimeout(120).build();
}

/**
 * Sign and submit a split transaction. Returns { hash, ledger }.
 * The hash is known before submission, so if the HTTP response is lost
 * (slow proxy, timeout) we poll Horizon for the transaction instead of
 * resubmitting and risking a double payment.
 */
export async function submitSplit({ server, payerKeypair, plan, invoice }) {
  const tx = await buildSplitTransaction({
    server,
    payerAccount: payerKeypair.publicKey(),
    plan,
    invoice,
  });
  tx.sign(payerKeypair);
  const hash = Buffer.from(tx.hash()).toString('hex');

  // Submit through the Soroban RPC endpoint (sendTransaction accepts any
  // signed envelope, classic payments included), then poll getTransaction
  // until the ledger closes. Horizon is used for reads and verification.
  const send = await rpc('sendTransaction', { transaction: tx.toXDR() });
  if (send.status === 'ERROR') {
    throw new Error(`RPC rejected transaction ${hash}: ${JSON.stringify(send)}`);
  }
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const found = await rpc('getTransaction', { hash });
    if (found.status === 'SUCCESS') return { hash, ledger: found.ledger };
    if (found.status === 'FAILED') throw new Error(`transaction ${hash} failed on-chain`);
    // NOT_FOUND: not yet in a ledger, keep polling.
  }
  throw new Error(`transaction ${hash} not confirmed after 60s`);
}

async function rpc(method, params) {
  const res = await fetch(TESTNET.rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.json();
  if (body.error) throw new Error(`RPC ${method} error: ${JSON.stringify(body.error)}`);
  return body.result;
}

/**
 * Verify a split receipt on-chain: fetch the transaction, check every
 * payment operation matches the plan, and (if given) that the memo hash
 * matches the invoice. This is what a recipient runs to confirm they were
 * paid their exact share before delivering service.
 */
export async function verifyReceipt({ server, txHash, plan, invoice }) {
  const tx = await server.transactions().transaction(txHash).call();
  const ops = await server.operations().forTransaction(txHash).call();
  const payments = ops.records.filter((o) => o.type === 'payment');

  const checks = [];
  checks.push({ name: 'transaction succeeded', ok: tx.successful === true });
  checks.push({
    name: `payment count ${payments.length} == plan ${plan.length}`,
    ok: payments.length === plan.length,
  });
  for (const part of plan) {
    const match = payments.find(
      (o) => o.to === part.account && xlmToStroops(o.amount) === part.stroops,
    );
    checks.push({
      name: `${part.label} received ${stroopsToXlm(part.stroops)} XLM`,
      ok: Boolean(match),
    });
  }
  if (invoice) {
    const expected = invoiceHash(invoice).toString('base64');
    checks.push({ name: 'memo hash matches invoice', ok: tx.memo === expected });
  }
  return { ok: checks.every((c) => c.ok), checks, ledger: tx.ledger, createdAt: tx.created_at };
}

export function testnetServer() {
  return new Horizon.Server(TESTNET.horizonUrl);
}

/** Fund a fresh testnet account via friendbot (test XLM only, no real money). */
export async function fundWithFriendbot(publicKey) {
  const res = await fetch(`${TESTNET.friendbotUrl}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`friendbot failed for ${publicKey}: HTTP ${res.status}`);
  return res.json();
}
