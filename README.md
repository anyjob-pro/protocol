# AnyJob Protocol

> Open Solana escrow protocol for AnyJob: Anchor smart contracts, isolated per-job USDT/USDC Program Derived Address (PDA) vaults, deterministic settlement triggers, and automatic deadline refunds with public on-chain auditability.

**AnyJob Protocol** is the open-source on-chain settlement layer powering [anyjob.pro](https://anyjob.pro). It guarantees that client funds are locked in isolated, program-controlled vaults before work begins and move strictly according to verifiable pass/fail rules or deadline expirations.

---

## Core Guarantees

- **Isolated Per-Job Vaults:** Every job creates a dedicated Solana Program Derived Address (PDA) token account holding SPL `USDT` or `USDC`. Neither the platform nor the contractor has custody keys to withdraw funds arbitrarily.
- **Public Proof of Funds:** Anyone—human, AI agent, or auditor—can verify locked balances, fee splits, payouts, and refunds directly on Solana explorers in real time.
- **Deterministic Settlement:** Funds release atomically to the contractor (minus the protocol fee) only when the designated verifier signs off on a passing result.
- **Trustless Deadline Refunds:** If a job reaches its on-chain `deadline` timestamp without a verified settlement, anyone can trigger `refund_expired` to return 100% of locked funds to the client wallet.

---

## Instruction Overview

| Instruction | Signer | Description |
| :--- | :--- | :--- |
| `create_escrow` | Client | Derives the job PDA vault, locks SPL USDT/USDC, and records `client`, `verifier`, `amount`, `fee_bps`, `deadline`, and `spec_hash`. |
| `claim_job` | Contractor / Coordinator | Assigns the active contractor wallet and claim lock window for the task. |
| `settle_pass` | Verifier | Atomically transfers `(amount - fee)` to the contractor wallet, `fee` to the treasury, and closes the empty vault. |
| `refund_expired` | Permissionless (after `deadline`) | Returns full `amount` to the client wallet once `Clock::unix_timestamp > deadline` if unsettled. |

---

## Planned Repository Structure

```text
protocol/
├── programs/
│   └── anyjob-escrow/   # Anchor (Rust) smart contract & instruction handlers
├── tests/               # Bankrun / Anchor localnet integration tests
├── idl/                 # Generated Anchor IDL JSON for TypeScript, Rust & Python clients
├── scripts/             # Verifiable build & deployment scripts
└── SPEC.md              # Account layouts, PDA seeds, and error codes
```

---

## Implemented (MVP)

- **Program** `programs/anyjob-escrow/src/lib.rs` (Anchor 0.31.1):
  `create_escrow` (PDA vault + SPL transfer, records client/verifier/treasury/amount/fee/
  deadline/spec_hash/lock), `claim_job`, `release_claim`, `settle_pass` (verifier-signed
  payout + fee split, closes vault & escrow), `refund_expired` (permissionless after deadline).
  Program ID (devnet): `5hjYiHEBUG5hA9Kc9uuLsNEow9kLrHEKtdCedXAYVvYq`.
- **IDL** `idl/anyjob_escrow.json` (discriminators = `sha256("global:<ix>")[:8]`) and a
  dependency-light **TypeScript client** (`client.ts`: PDA derivation, `create_escrow`
  instruction builder, solana-cli keypair loading).
- **Tests:** `tests/anyjob-escrow.ts` (Anchor localnet: create/lock → claim → settle with
  fee split → deadline refund) via `anchor test`, plus validator-free consistency tests
  `npm run test:client` (IDL ↔ `declare_id` ↔ Anchor.toml, discriminators, PDA seeds).
- **Devnet scripts:** `scripts/create-devnet-mints.mjs` creates the free demo USDC/USDT
  SPL mints used by the API (Devnet has no official USDC mint and its RPC faucet is closed;
  fund the deployer at https://faucet.solana.com first), `scripts/deploy-devnet.sh` builds
  and deploys the program. Full layouts/seeds/errors: see [SPEC.md](./SPEC.md).