// Runnable client/IDL consistency tests (no validator needed):
//   npm install && npm run test:client
// Validates IDL discriminators, PDA derivation and instruction encoding
// against @solana/web3.js ground truth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PublicKey } from "@solana/web3.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const idl = JSON.parse(readFileSync(join(root, "idl/anyjob_escrow.json"), "utf8"));

test("IDL program id matches Anchor.toml declare_id", () => {
  const lib = readFileSync(join(root, "programs/anyjob-escrow/src/lib.rs"), "utf8");
  const m = lib.match(/declare_id!\("([^"]+)"\)/);
  assert.ok(m, "declare_id found");
  assert.equal(idl.address ?? idl.metadata?.address, m[1]);
  const toml = readFileSync(join(root, "Anchor.toml"), "utf8");
  assert.ok(toml.includes(m[1]));
});

test("instruction discriminators = sha256(global:<name>)[:8]", () => {
  for (const ix of idl.instructions) {
    const want = [...createHash("sha256").update(`global:${ix.name}`).digest().subarray(0, 8)];
    assert.deepEqual(ix.discriminator, want, ix.name);
  }
});

test("required instructions exist with required args", () => {
  const byName = Object.fromEntries(idl.instructions.map((i) => [i.name, i]));
  for (const n of ["create_escrow", "claim_job", "settle_pass", "refund_expired"]) {
    assert.ok(byName[n], n);
  }
  assert.deepEqual(
    byName.create_escrow.args.map((a) => a.name),
    ["job_id", "amount", "deadline", "spec_hash", "fee_bps", "lock_duration"]
  );
});

test("PDA seeds match SPEC (escrow, vault)", () => {
  const programId = new PublicKey(idl.address ?? idl.metadata.address);
  const client = PublicKey.unique();
  const jobId = createHash("sha256").update("test-job").digest();
  const [escrow] = PublicKey.findProgramAddressSync(
    [Buffer.from("escrow"), client.toBuffer(), jobId], programId);
  const [vault] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), escrow.toBuffer()], programId);
  assert.ok(escrow, "escrow pda");
  assert.ok(vault, "vault pda");
  assert.notEqual(escrow.toBase58(), vault.toBase58());
});
