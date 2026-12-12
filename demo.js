// OrbitSplit end-to-end demo on Stellar testnet.
//
// Scenario: an AI agent buys 1,000 API calls at 0.01 XLM each (10 XLM
// total). One atomic transaction splits the payment:
//   70% to the API provider, 25% to the model provider, 5% platform fee,
// with the invoice hash in the memo. Then the receipt is verified
// on-chain, the way a recipient would before delivering service.
//
// Run: npm run demo
// Accounts are generated on first run and cached in .demo-accounts.json
// (testnet keys only — never use them with real funds).

import { Keypair } from '@stellar/stellar-sdk';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  TESTNET,
  fundWithFriendbot,
  planSplit,
  stroopsToXlm,
  submitSplit,
  testnetServer,
  verifyReceipt,
  xlmToStroops,
} from './src/orbitsplit.js';

const ACCOUNTS_FILE = new URL('./.demo-accounts.json', import.meta.url).pathname;
const ROLES = ['agent', 'apiProvider', 'modelProvider', 'platform'];

async function loadOrCreateAccounts(server) {
  if (existsSync(ACCOUNTS_FILE)) {
    const saved = JSON.parse(readFileSync(ACCOUNTS_FILE, 'utf8'));
    return Object.fromEntries(ROLES.map((r) => [r, Keypair.fromSecret(saved[r])]));
  }
  const accounts = Object.fromEntries(ROLES.map((r) => [r, Keypair.random()]));
  console.log('Funding fresh testnet accounts via friendbot...');
  for (const role of ROLES) {
    await fundWithFriendbot(accounts[role].publicKey());
    console.log(`  ${role}: ${accounts[role].publicKey()}`);
  }
  writeFileSync(
    ACCOUNTS_FILE,
    JSON.stringify(Object.fromEntries(ROLES.map((r) => [r, accounts[r].secret()])), null, 2),
  );
  return accounts;
}

async function balance(server, publicKey) {
  const account = await server.loadAccount(publicKey);
  return account.balances.find((b) => b.asset_type === 'native').balance;
}

const server = testnetServer();
const accounts = await loadOrCreateAccounts(server);

const invoice = {
  id: `inv-${Date.now()}`,
  service: 'llm-api-calls',
  quantity: 1000,
  unitPriceXlm: '0.01',
  totalXlm: '10',
  payer: accounts.agent.publicKey(),
};

const plan = planSplit(xlmToStroops(invoice.totalXlm), [
  { account: accounts.apiProvider.publicKey(), bps: 7000, label: 'API provider (70%)' },
  { account: accounts.modelProvider.publicKey(), bps: 2500, label: 'Model provider (25%)' },
  { account: accounts.platform.publicKey(), bps: 500, label: 'Platform fee (5%)' },
]);

console.log(`\nInvoice ${invoice.id}: ${invoice.quantity} API calls = ${invoice.totalXlm} XLM`);
for (const part of plan) {
  console.log(`  ${part.label}: ${stroopsToXlm(part.stroops)} XLM -> ${part.account}`);
}
console.log(`\nAgent balance before: ${await balance(server, accounts.agent.publicKey())} XLM`);

console.log('\nSubmitting atomic split transaction to Stellar testnet...');
const result = await submitSplit({ server, payerKeypair: accounts.agent, plan, invoice });
console.log(`  tx hash: ${result.hash}`);
console.log(`  ledger:  ${result.ledger}`);
console.log(`  explorer: ${TESTNET.explorerTx(result.hash)}`);

console.log('\nVerifying receipt on-chain...');
const verdict = await verifyReceipt({ server, txHash: result.hash, plan, invoice });
for (const check of verdict.checks) {
  console.log(`  ${check.ok ? 'PASS' : 'FAIL'}  ${check.name}`);
}
console.log(`\nAgent balance after:  ${await balance(server, accounts.agent.publicKey())} XLM`);
console.log(verdict.ok ? '\nReceipt verified: every party got their exact share, atomically.' : '\nVerification FAILED');
process.exit(verdict.ok ? 0 : 1);
