# AnyJob Escrow Protocol — SPEC

Program: `anyjob-escrow` · Program ID (devnet): `5hjYiHEBUG5hA9Kc9uuLsNEow9kLrHEKtdCedXAYVvYq`
Framework: Anchor 0.31.1 · Token: SPL Token (classic) USDT/USDC · Network: Solana Devnet (`https://api.devnet.solana.com`)

## PDAs

| Account | Seeds | Notes |
|---|---|---|
| Escrow state | `["escrow", client_pubkey, job_id(32 bytes)]` | `job_id` = SHA-256 of the off-chain job UUID bytes |
| Vault (SPL token account) | `["vault", escrow_pda]` | Token authority = escrow PDA; mint = job token mint |

Both use canonical bump search (`findProgramAddress`).

## Instructions

| Instruction | Signer(s) | Args | Effect |
|---|---|---|---|
| `create_escrow` | client | `job_id:[u8;32], amount:u64, deadline:i64, spec_hash:[u8;32], fee_bps:u16, lock_duration:i64` | Creates escrow+vault PDAs, transfers `amount` (base units) client ATA → vault, records client/verifier/treasury/amount/fee/deadline/spec/lock window |
| `claim_job` | contractor | `lock_duration:i64` | Sets contractor if unclaimed or prior lock expired; `lock_expires_at = min(now+lock_duration, deadline)` |
| `release_claim` | contractor | — | Clears contractor/lock so the job can be re-claimed |
| `settle_pass` | verifier | — | Pays `amount-fee` → contractor ATA, `fee` → treasury ATA, closes vault→client and escrow→client (rent). Requires active lock |
| `refund_expired` | anyone | — | After `deadline`: returns 100% → client ATA, closes vault+escrow |

Fee: `fee = amount * fee_bps / 10000`, `fee_bps ≤ 1000` (10%). Default API fee: 250 bps (2.5%).

## Escrow account layout (251 bytes incl. discriminator)

Order: `client, verifier, treasury, contractor, token_mint` (5×32 pubkeys),
`job_id[32], spec_hash[32]`, `amount:u64`, `deadline:i64`, `claimed_at:i64`,
`lock_expires_at:i64`, `lock_duration:i64`, `created_at:i64` (5×8),
`fee_bps:u16`, `bump:u8`, `vault_bump:u8`, `settled:bool`. Anchor discriminator:
first 8 bytes of `SHA256("account:Escrow")`.

## Errors (6000+)

InvalidAmount, FeeTooHigh, DeadlinePassed, InvalidLockDuration, InvalidMint,
JobAlreadyClaimed, NotClaimant, NoContractor, LockExpired, NotExpired,
AlreadySettled, UnauthorizedVerifier, UnauthorizedTreasury,
UnauthorizedClient, Overflow. See `idl/anyjob_escrow.json`.

## Events

`EscrowCreated`, `JobClaimed`, `ClaimReleased`, `EscrowSettled` (payout+fee),
`EscrowRefunded`.

## Devnet tokens

Solana Devnet has no official USDC/USDT mint, and the public RPC faucet is closed
(`requestAirdrop` → 410; fund a wallet at https://faucet.solana.com). The MVP therefore
creates its own 6-decimal demo mints with `scripts/create-devnet-mints.mjs` and passes
them to the API via `ANYJOB_USDC_MINT` / `ANYJOB_USDT_MINT` (visible in `GET /v1/health`).
Until a funded deployer runs that script, the API falls back to placeholder mint
addresses in demo-ledger mode (no on-chain transfers occur in that mode).
Decimals: 6. Amounts on-chain are base units (`amount_human * 10^6`).

## Escrow modes in the API

The REST API mirrors this state machine exactly. While the program is being
deployed to devnet (`ESCROW_MODE=demo-ledger`, the MVP default), the API
derives the *same* PDAs, records the same ledger transitions
(Deposited → Settled/Refunded) and returns the unsigned instruction payload
(discriminator + Borsh args + account list) for local signing. Once the
program is deployed and `ESCROW_MODE=onchain`, the client/agent signs and
sends the transaction and the verifier signer submits `settle_pass` on PASS.
See `scripts/deploy-devnet.sh`.
