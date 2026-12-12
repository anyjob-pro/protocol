#!/usr/bin/env bash
# Deploy anyjob-escrow to Solana Devnet (free). Requires: rust, solana-cli, anchor.
# Usage: bash scripts/deploy-devnet.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$HOME/.local/bin:$PATH"

solana config set --url https://api.devnet.solana.com
# Deployer keypair + devnet SOL from the public faucet RPC (no API key needed)
if [ ! -f ~/.config/solana/id.json ]; then solana-keygen new --no-bip39-passphrase -o ~/.config/solana/id.json; fi
echo "Deployer: $(solana address)"
solana airdrop 5 || echo "Airdrop rate-limited — retry in a minute, or fund from https://faucet.solana.com"

anchor build
PROGRAM_ID=$(grep -oE '[1-9A-HJ-NP-Za-km-z]{32,44}' Anchor.toml | head -1)
echo "Program ID (Anchor.toml): $PROGRAM_ID"
anchor deploy --provider.cluster devnet || solana program deploy target/deploy/anyjob_escrow.so \
  --program-id <(anchor keys list | grep anyjob || true) 2>/dev/null || \
  solana program deploy target/deploy/anyjob_escrow.so --keypair ~/.config/solana/id.json

echo "Done. Verify: solana program show $PROGRAM_ID --url https://api.devnet.solana.com"
echo "Then set ESCROW_MODE=onchain on the API and restart it."
