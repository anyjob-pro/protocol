/**
 * TypeScript client helpers for the AnyJob escrow program.
 * Mirrors idl/anyjob_escrow.json and programs/anyjob-escrow/src/lib.rs.
 * `job_id` and `spec_hash` are 32-byte arrays (SHA-256 digests).
 */
import { PublicKey, TransactionInstruction, SystemProgram, Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { createHash } from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

export const PROGRAM_ID = new PublicKey(
  process.env.ANYJOB_ESCROW_PROGRAM_ID ?? "5hjYiHEBUG5hA9Kc9uuLsNEow9kLrHEKtdCedXAYVvYq"
);
export { TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID };
export const SYSTEM_PROGRAM_ID = SystemProgram.programId;

export function discriminator(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

export function jobIdFromUuid(uuid: string): Buffer {
  return createHash("sha256").update(uuid).digest();
}

export function deriveEscrowPda(client: PublicKey, jobId: Buffer): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("escrow"), client.toBuffer(), jobId],
    PROGRAM_ID
  )[0];
}

export function deriveVaultPda(escrow: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), escrow.toBuffer()], PROGRAM_ID)[0];
}

function u64le(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
}
function i64le(n: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(n);
  return b;
}
const u16le = (n: number): Buffer => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };

export interface CreateEscrowParams {
  client: PublicKey;
  verifier: PublicKey;
  treasury: PublicKey;
  tokenMint: PublicKey;
  clientTokenAccount: PublicKey;
  jobId: Buffer;
  amountBaseUnits: bigint;
  deadlineUnix: bigint;
  specHash: Buffer;
  feeBps: number;
  lockDurationSec: bigint;
}

/** Unsigned `create_escrow` instruction — sign locally with the client wallet. */
export function createCreateEscrowInstruction(p: CreateEscrowParams): TransactionInstruction {
  const escrow = deriveEscrowPda(p.client, p.jobId);
  const vault = deriveVaultPda(escrow);
  const data = Buffer.concat([
    discriminator("create_escrow"),
    p.jobId,
    u64le(p.amountBaseUnits),
    i64le(p.deadlineUnix),
    p.specHash,
    u16le(p.feeBps),
    i64le(p.lockDurationSec),
  ]);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: escrow, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: p.client, isSigner: true, isWritable: true },
      { pubkey: p.verifier, isSigner: false, isWritable: false },
      { pubkey: p.treasury, isSigner: false, isWritable: false },
      { pubkey: p.tokenMint, isSigner: false, isWritable: false },
      { pubkey: p.clientTokenAccount, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SYSTEM_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/** Load a solana-cli keypair JSON file (array of 64 bytes). Supports `~`. */
export function loadKeypair(filePath: string): Keypair {
  const resolved = filePath.startsWith("~") ? path.join(os.homedir(), filePath.slice(1)) : filePath;
  const secret = JSON.parse(fs.readFileSync(resolved, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}
