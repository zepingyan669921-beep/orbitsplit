# OrbitSplit

**Atomic revenue splits for AI-agent micropayments on Stellar.**

When an AI agent pays for an API call, the money rarely belongs to one
party: the API provider, the model provider behind it, and the platform
all take a cut. Today that split happens later, off-chain, through
invoices and trust. OrbitSplit settles it in **one Stellar transaction**:
multiple payment operations pay every party their exact share atomically —
either everyone is paid or nobody is — and the invoice hash in the memo
makes the transaction itself the verifiable receipt.

## Live proof (Stellar testnet)

A real split settled on testnet — an agent paying 10 XLM for 1,000 API
calls, split 70 / 25 / 5:

- **Transaction:** [`e9554149f3a1bb50ad7b428743714e6a48d3443b0be75a9442b44cd6a0e3a355`](https://stellar.expert/explorer/testnet/tx/e9554149f3a1bb50ad7b428743714e6a48d3443b0be75a9442b44cd6a0e3a355)
- **Ledger:** 6209697 · **Fee:** 0.00003 XLM total for all three payments
- API provider received 7 XLM, model provider 2.5 XLM, platform 0.5 XLM,
  memo = SHA-256 of the invoice JSON. Verified on-chain by the demo's
  receipt checker (all checks PASS).

Demo accounts (testnet only):

| Role | Account |
| --- | --- |
| AI agent (payer) | `GA4MJCKGLGIOOEJ3B7NLQTIWNRKDIZLLZ25Y524WSU6PKT4F37T5KFLF` |
| API provider (70%) | `GCMCVSWXFSDGH6C72T3QRZ4VCAEG4AT64REAATNBAJLCPWA3WYDMVWUJ` |
| Model provider (25%) | `GBJ55GB53AESZTTHL6DT5MNH5MYATCDPN3D3XYI6CHWLNLXMU35HVEAD` |
| Platform (5%) | `GBXZ34VV6T2ZNYB5U3JRYVEHSGKATKWDHG4HJ4UDOUGNKZNQQX7VC4TK` |

## How it works

1. **Plan** — `planSplit(total, shares)` splits an amount by basis points
   in exact stroops (BigInt, no floats). Rounding remainder goes to the
   largest share, so parts always sum exactly to the total.
2. **Pay** — `submitSplit()` builds one transaction with a payment
   operation per recipient and the invoice hash as a memo, signs it, and
   submits via the Soroban RPC `sendTransaction`, polling
   `getTransaction` until the ledger closes.
3. **Verify** — `verifyReceipt(txHash, plan, invoice)` fetches the
   transaction from Horizon and checks every payment matches the plan and
   the memo matches the invoice. A recipient runs this before delivering
   service: no trust in the payer's word, just the ledger.

Why Stellar fits: ~5-second finality, fees around a hundred-thousandth of
a cent per operation, and multi-operation transactions that settle
atomically — exactly what per-call agent payments need and card rails
can't do.

## Run it

```bash
npm install
npm test     # split-math unit tests
npm run demo # end-to-end on testnet: fund accounts, split 10 XLM, verify
```

The demo generates four testnet accounts on first run (funded by
friendbot, cached in `.demo-accounts.json` — testnet keys only), submits a
fresh split, and prints the transaction hash plus the verification result.

Open `dashboard.html` in a browser to see the demo receipt visualized
straight from Horizon, or paste any testnet transaction hash to inspect
its split.

## Layout

```
src/orbitsplit.js   core library: planSplit, submitSplit, verifyReceipt
demo.js             end-to-end testnet demo
dashboard.html      receipt visualizer (reads Horizon, no build step)
test/split.test.js  unit tests for the split math
```

## Roadmap

- Soroban escrow contract for pay-as-you-go balances (agent pre-funds,
  contract releases per call with the same split rules)
- USDC support via Stellar assets and path payments (pay in XLM, receive
  in USDC)
- HTTP 402 middleware so any API can charge agents per call with an
  OrbitSplit receipt as the payment proof

## License

MIT
