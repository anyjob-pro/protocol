import * as anchor from "@coral-xyz/anchor";
import { PublicKey, Keypair, SystemProgram } from "@solana/web3.js";
import {
  createMint,
  createAssociatedTokenAccount,
  mintTo,
  getAccount,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import assert from "assert";

// Integration test for `anchor test` (localnet validator) and, with
// anchor-bankrun, in-process. Run: `anchor test` in this repo root.
describe("anyjob-escrow", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.AnyjobEscrow as anchor.Program;
  const wallet = provider.wallet as anchor.Wallet;

  let mint: PublicKey;
  let clientAta: PublicKey;
  let contractorAta: PublicKey;
  let treasuryAta: PublicKey;
  const verifier = Keypair.generate();
  const contractor = Keypair.generate();
  const jobId = anchor.utils.bytes(new Uint8Array(32).fill(7));
  const specHash = anchor.utils.bytes(new Uint8Array(32).fill(9));
  const AMOUNT = new anchor.BN(5_000_000); // 5.0 tokens, 6 decimals

  const escrowPda = PublicKey.findProgramAddressSync(
    [Buffer.from("escrow"), wallet.publicKey.toBuffer(), Buffer.from(jobId)],
    program.programId
  )[0];
  const vaultPda = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), escrowPda.toBuffer()],
    program.programId
  )[0];

  before(async () => {
    mint = await createMint(provider.connection, wallet.payer, wallet.publicKey, null, 6);
    clientAta = await createAssociatedTokenAccount(provider.connection, wallet.payer, mint, wallet.publicKey);
    contractorAta = await createAssociatedTokenAccount(provider.connection, wallet.payer, mint, contractor.publicKey);
    treasuryAta = await createAssociatedTokenAccount(provider.connection, wallet.payer, mint, wallet.publicKey);
    await mintTo(provider.connection, wallet.payer, mint, clientAta, wallet.publicKey, 100_000_000);
    await provider.connection.requestAirdrop(verifier.publicKey, 2_000_000_000);
    await provider.connection.requestAirdrop(contractor.publicKey, 2_000_000_000);
  });

  it("creates escrow and locks funds in the PDA vault", async () => {
    const deadline = new anchor.BN(Date.now() / 1000 + 3600);
    await program.methods
      .createEscrow(jobId, AMOUNT, deadline, specHash, 250, new anchor.BN(900))
      .accounts({
        escrow: escrowPda,
        vault: vaultPda,
        client: wallet.publicKey,
        verifier: verifier.publicKey,
        treasury: wallet.publicKey,
        tokenMint: mint,
        clientTokenAccount: clientAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const state = await program.account.escrow.fetch(escrowPda);
    assert.strictEqual(state.amount.toString(), AMOUNT.toString());
    assert.strictEqual(state.feeBps, 250);
    const vault = await getAccount(provider.connection, vaultPda);
    assert.strictEqual(vault.amount.toString(), AMOUNT.toString());
  });

  it("claims, settles on PASS with fee split, and closes accounts", async () => {
    await program.methods
      .claimJob(new anchor.BN(900))
      .accounts({ escrow: escrowPda, contractor: contractor.publicKey })
      .signers([contractor])
      .rpc();
    await program.methods
      .settlePass()
      .accounts({
        escrow: escrowPda,
        vault: vaultPda,
        tokenMint: mint,
        verifier: verifier.publicKey,
        contractor: contractor.publicKey,
        contractorTokenAccount: contractorAta,
        treasury: wallet.publicKey,
        treasuryTokenAccount: treasuryAta,
        client: wallet.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([verifier])
      .rpc();
    const fee = Number(AMOUNT.toString()) * 250 / 10_000;
    const contractorBal = await getAccount(provider.connection, contractorAta);
    assert.strictEqual(Number(contractorBal.amount), Number(AMOUNT.toString()) - fee);
    assert.strictEqual(await provider.connection.getAccountInfo(escrowPda), null);
    assert.strictEqual(await provider.connection.getAccountInfo(vaultPda), null);
  });

  it("refunds 100% after the deadline (permissionless)", async () => {
    const jobId2 = anchor.utils.bytes(new Uint8Array(32).fill(11));
    const escrow2 = PublicKey.findProgramAddressSync(
      [Buffer.from("escrow"), wallet.publicKey.toBuffer(), Buffer.from(jobId2)],
      program.programId
    )[0];
    const vault2 = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), escrow2.toBuffer()],
      program.programId
    )[0];
    await program.methods
      .createEscrow(jobId2, AMOUNT, new anchor.BN(Date.now() / 1000 + 1), specHash, 250, new anchor.BN(60))
      .accounts({
        escrow: escrow2, vault: vault2, client: wallet.publicKey,
        verifier: verifier.publicKey, treasury: wallet.publicKey, tokenMint: mint,
        clientTokenAccount: clientAta, tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .rpc();
    await new Promise((r) => setTimeout(r, 2000));
    const before = await getAccount(provider.connection, clientAta);
    await program.methods
      .refundExpired()
      .accounts({
        escrow: escrow2, vault: vault2, tokenMint: mint, client: wallet.publicKey,
        clientTokenAccount: clientAta, caller: wallet.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
      })
      .rpc();
    const after = await getAccount(provider.connection, clientAta);
    assert.strictEqual(Number(after.amount) - Number(before.amount), Number(AMOUNT.toString()));
  });
});
