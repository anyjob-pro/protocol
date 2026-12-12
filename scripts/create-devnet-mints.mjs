#!/usr/bin/env node
// Create AnyJob demo SPL mints on Solana Devnet (free, public RPC — no API key).
// Devnet has no official USDC/USDT mint, so the MVP deploys its own 6-decimal
// demo mints and funds the deployer ATA. Idempotent: set ANYJOB_USDC_MINT /
// ANYJOB_USDT_MINT to reuse existing mints (only tops up supply if needed).
// Usage: node scripts/create-devnet-mints.mjs
// Deployer keypair: $DEPLOYER_KEYPAIR or ~/.config/anyjob/deployer.json (created, 0600).
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createMint, createAssociatedTokenAccount, mintTo, getAccount, getAssociatedTokenAddress } from "@solana/spl-token";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const RPC = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const keyPath = (process.env.DEPLOYER_KEYPAIR || "~/.config/anyjob/deployer.json").replace("~", homedir());

let deployer;
if (existsSync(keyPath)) {
  deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, "utf8"))));
} else {
  deployer = Keypair.generate();
  mkdirSync(dirname(keyPath), { recursive: true });
  writeFileSync(keyPath, JSON.stringify([...deployer.secretKey]), { mode: 0o600 });
  chmodSync(keyPath, 0o600);
}
const conn = new Connection(RPC, "confirmed");
console.log(`deployer: ${deployer.publicKey.toBase58()}  keypair: ${keyPath}`);
console.log(`explorer: https://explorer.solana.com/address/${deployer.publicKey.toBase58()}?cluster=devnet`);

let bal = await conn.getBalance(deployer.publicKey);
console.log(`SOL balance: ${bal / LAMPORTS_PER_SOL}`);
if (bal < LAMPORTS_PER_SOL) {
  console.log("requesting devnet airdrop (2 SOL)…");
  try {
    const sig = await conn.requestAirdrop(deployer.publicKey, 2 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
    bal = await conn.getBalance(deployer.publicKey);
    console.log(`SOL balance now: ${bal / LAMPORTS_PER_SOL}`);
  } catch (e) {
    console.error(`airdrop failed: ${e.message} — fund the deployer at https://faucet.solana.com then re-run`);
    process.exit(1);
  }
}

async function ensureMint(label, existing) {
  let mint;
  if (existing) {
    mint = new (await import("@solana/web3.js")).PublicKey(existing);
    console.log(`${label}: reusing ${mint.toBase58()}`);
  } else {
    mint = await createMint(conn, deployer, deployer.publicKey, deployer.publicKey, 6);
    console.log(`${label}: created ${mint.toBase58()}`);
  }
  const ata = await createAssociatedTokenAccount(conn, deployer, mint, deployer.publicKey);
  const acct = await getAccount(conn, ata).catch(() => null);
  const have = acct ? Number(acct.amount) : 0;
  const target = 1_000_000 * 10 ** 6;
  if (have < target) {
    await mintTo(conn, deployer, mint, ata, deployer.publicKey, target - have);
    console.log(`${label}: deployer ATA funded to ${(target / 10 ** 6).toLocaleString()} (demo supply)`);
  } else {
    console.log(`${label}: deployer ATA already funded (${have / 10 ** 6})`);
  }
  return mint.toBase58();
}

const usdc = await ensureMint("USDC (AnyJob demo)", process.env.ANYJOB_USDC_MINT);
const usdt = await ensureMint("USDT (AnyJob demo)", process.env.ANYJOB_USDT_MINT);
console.log("\n=== ANYJOB DEVNET DEMO MINTS ===");
console.log(JSON.stringify({ usdcMint: usdc, usdtMint: usdt, deployer: deployer.publicKey.toBase58() }, null, 2));
console.log(`Set on the API: ANYJOB_USDC_MINT=${usdc} ANYJOB_USDT_MINT=${usdt}`);
