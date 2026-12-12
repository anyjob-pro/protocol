#!/usr/bin/env bash
# Deploy anyjob-escrow to Solana Devnet (free). Requires: rust, solana-cli, anchor.
# Usage: bash scripts/deploy-devnet.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.local/bin:$PATH"

solana config set --url https://api.devnet.solana.com
# Deployer wallet must hold Devnet SOL. NOTE: the public RPC faucet is closed on
# devnet (requestAirdrop -> 410) — fund the deployer at https://faucet.solana.com
# (select Devnet, paste the address below, request ~2 SOL for rent+fees).
if [ ! -f ~/.config/solana/id.json ]; then
  echo "No deployer keypair at ~/.config/solana/id.json — create one (solana-keygen new) and fund it first."
  exit 1
fi
echo "Deployer: $(solana address)"
BAL=$(solana balance)
echo "Deployer balance: $BAL SOL"

anchor build
PROGRAM_ID=$(grep -oE '[1-9A-HJ-NP-Za-km-z]{32,44}' Anchor.toml | head -1)
echo "Program ID (Anchor.toml): $PROGRAM_ID"
# anchor build generates a fresh target/deploy keypair that may NOT match
# Anchor.toml; if PROGRAM_KEYPAIR is set, install it so the deploy uses the
# declared program id. NEVER commit a program keypair to git.
if [ -n "${PROGRAM_KEYPAIR:-}" ] && [ -f "$PROGRAM_KEYPAIR" ]; then
  cp "$PROGRAM_KEYPAIR" target/deploy/anyjob_escrow-keypair.json
  chmod 600 target/deploy/anyjob_escrow-keypair.json
  echo "Installed program keypair from $PROGRAM_KEYPAIR"
fi
anchor deploy --provider.cluster devnet --program-keypair target/deploy/anyjob_escrow-keypair.json || \
  solana program deploy target/deploy/anyjob_escrow.so --program-id target/deploy/anyjob_escrow-keypair.json --keypair ~/.config/solana/id.json

echo "Done. Verify: solana program show $PROGRAM_ID --url https://api.devnet.solana.com"
echo "Then set ESCROW_MODE=onchain on the API and restart it."
