//! AnyJob Escrow — trustless, fixed-price task settlement on Solana.
//!
//! Every job gets an isolated PDA token vault. Funds move only according to
//! deterministic rules: the verifier signs `settle_pass` when the automated
//! pass/fail sandbox passes, or anyone can call `refund_expired` after the
//! on-chain deadline. See `SPEC.md` for account layouts, seeds and errors.

use anchor_lang::prelude::*;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, CloseAccount, Transfer},
};

declare_id!("5hjYiHEBUG5hA9Kc9uuLsNEow9kLrHEKtdCedXAYVvYq");

/// Maximum protocol fee: 10% (1000 basis points).
pub const MAX_FEE_BPS: u16 = 1000;

#[program]
pub mod anyjob_escrow {
    use super::*;

    /// Lock `amount` of SPL stablecoin from the client into a fresh per-job
    /// PDA vault. Records client, verifier, treasury, amount, fee, deadline,
    /// lock window and the verification `spec_hash`.
    pub fn create_escrow(
        ctx: Context<CreateEscrow>,
        job_id: [u8; 32],
        amount: u64,
        deadline: i64,
        spec_hash: [u8; 32],
        fee_bps: u16,
        lock_duration: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(amount > 0, EscrowError::InvalidAmount);
        require!(fee_bps <= MAX_FEE_BPS, EscrowError::FeeTooHigh);
        require!(deadline > now, EscrowError::DeadlinePassed);
        require!(lock_duration > 0, EscrowError::InvalidLockDuration);
        require!(
            ctx.accounts.token_mint.key() != Pubkey::default(),
            EscrowError::InvalidMint
        );

        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.client_token_account.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.client.to_account_info(),
                },
            ),
            amount,
        )?;

        let escrow = &mut ctx.accounts.escrow;
        escrow.client = ctx.accounts.client.key();
        escrow.verifier = ctx.accounts.verifier.key();
        escrow.treasury = ctx.accounts.treasury.key();
        escrow.contractor = Pubkey::default();
        escrow.job_id = job_id;
        escrow.amount = amount;
        escrow.fee_bps = fee_bps;
        escrow.deadline = deadline;
        escrow.claimed_at = 0;
        escrow.lock_expires_at = 0;
        escrow.lock_duration = lock_duration;
        escrow.created_at = now;
        escrow.spec_hash = spec_hash;
        escrow.token_mint = ctx.accounts.token_mint.key();
        escrow.bump = ctx.bumps.escrow;
        escrow.vault_bump = ctx.bumps.vault;
        escrow.settled = false;

        emit!(EscrowCreated {
            escrow: escrow.key(),
            client: escrow.client,
            verifier: escrow.verifier,
            job_id,
            amount,
            deadline,
            spec_hash,
        });
        Ok(())
    }

    /// Exclusively claim the job for `lock_duration` seconds (the 1-active-lock
    /// rule is enforced by the API/coordinator layer; on-chain this records the
    /// single active contractor and lock window). A claim may be re-taken once
    /// the previous lock has expired.
    pub fn claim_job(ctx: Context<ClaimJob>, lock_duration: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let escrow = &mut ctx.accounts.escrow;
        require!(lock_duration > 0, EscrowError::InvalidLockDuration);
        require!(now < escrow.deadline, EscrowError::DeadlinePassed);
        require!(
            escrow.contractor == Pubkey::default() || now > escrow.lock_expires_at,
            EscrowError::JobAlreadyClaimed
        );
        escrow.contractor = ctx.accounts.contractor.key();
        escrow.claimed_at = now;
        escrow.lock_expires_at = now
            .checked_add(lock_duration)
            .ok_or(EscrowError::Overflow)?
            .min(escrow.deadline);
        emit!(JobClaimed {
            escrow: escrow.key(),
            contractor: escrow.contractor,
            lock_expires_at: escrow.lock_expires_at,
        });
        Ok(())
    }

    /// Contractor voluntarily returns the job before the lock expires so
    /// another contractor can claim it.
    pub fn release_claim(ctx: Context<ReleaseClaim>) -> Result<()> {
        let escrow = &mut ctx.accounts.escrow;
        require!(
            escrow.contractor == ctx.accounts.contractor.key(),
            EscrowError::NotClaimant
        );
        escrow.contractor = Pubkey::default();
        escrow.claimed_at = 0;
        escrow.lock_expires_at = 0;
        emit!(ClaimReleased {
            escrow: escrow.key(),
            contractor: ctx.accounts.contractor.key(),
        });
        Ok(())
    }

    /// Verifier-signed settlement: pays `(amount - fee)` to the contractor,
    /// `fee` to the treasury, closes the vault and the escrow PDA.
    pub fn settle_pass(ctx: Context<SettlePass>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (amount, fee_bps, bump) = {
            let e = &ctx.accounts.escrow;
            require!(!e.settled, EscrowError::AlreadySettled);
            require!(
                e.contractor != Pubkey::default(),
                EscrowError::NoContractor
            );
            require!(now <= e.lock_expires_at, EscrowError::LockExpired);
            require!(now <= e.deadline, EscrowError::DeadlinePassed);
            (e.amount, e.fee_bps, e.bump)
        };
        let fee = (amount as u128 * fee_bps as u128 / 10_000u128) as u64;
        let payout = amount.checked_sub(fee).ok_or(EscrowError::Overflow)?;

        let client_key = ctx.accounts.escrow.client;
        let job_id = ctx.accounts.escrow.job_id;
        let seeds: &[&[u8]] = &[
            b"escrow",
            client_key.as_ref(),
            &job_id,
            &[bump],
        ];
        let signer = &[seeds];

        if payout > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.contractor_token_account.to_account_info(),
                        authority: ctx.accounts.escrow.to_account_info(),
                    },
                    signer,
                ),
                payout,
            )?;
        }
        if fee > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.treasury_token_account.to_account_info(),
                        authority: ctx.accounts.escrow.to_account_info(),
                    },
                    signer,
                ),
                fee,
            )?;
        }
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.vault.to_account_info(),
                destination: ctx.accounts.client.to_account_info(),
                authority: ctx.accounts.escrow.to_account_info(),
            },
            signer,
        ))?;
        // The empty escrow PDA is closed to the client by the `close`
        // constraint on the account in the context.
        emit!(EscrowSettled {
            escrow: ctx.accounts.escrow.key(),
            contractor: ctx.accounts.escrow.contractor,
            payout,
            fee,
        });
        Ok(())
    }

    /// Permissionless deadline refund: after `deadline`, anyone may return
    /// 100% of the locked amount to the client and close vault + escrow.
    pub fn refund_expired(ctx: Context<RefundExpired>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (amount, bump) = {
            let e = &ctx.accounts.escrow;
            require!(!e.settled, EscrowError::AlreadySettled);
            require!(now > e.deadline, EscrowError::NotExpired);
            (e.amount, e.bump)
        };
        let client_key = ctx.accounts.escrow.client;
        let job_id = ctx.accounts.escrow.job_id;
        let seeds: &[&[u8]] = &[
            b"escrow",
            client_key.as_ref(),
            &job_id,
            &[bump],
        ];
        let signer = &[seeds];

        if amount > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.vault.to_account_info(),
                        to: ctx.accounts.client_token_account.to_account_info(),
                        authority: ctx.accounts.escrow.to_account_info(),
                    },
                    signer,
                ),
                amount,
            )?;
        }
        token::close_account(CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            CloseAccount {
                account: ctx.accounts.vault.to_account_info(),
                destination: ctx.accounts.client.to_account_info(),
                authority: ctx.accounts.escrow.to_account_info(),
            },
            signer,
        ))?;
        emit!(EscrowRefunded {
            escrow: ctx.accounts.escrow.key(),
            client: ctx.accounts.escrow.client,
            amount,
        });
        Ok(())
    }
}

/// Per-job escrow state. Ordered to avoid padding waste reads on-chain.
#[account]
pub struct Escrow {
    pub client: Pubkey,
    pub verifier: Pubkey,
    pub treasury: Pubkey,
    pub contractor: Pubkey,
    pub token_mint: Pubkey,
    pub job_id: [u8; 32],
    pub spec_hash: [u8; 32],
    pub amount: u64,
    pub deadline: i64,
    pub claimed_at: i64,
    pub lock_expires_at: i64,
    pub lock_duration: i64,
    pub created_at: i64,
    pub fee_bps: u16,
    pub bump: u8,
    pub vault_bump: u8,
    pub settled: bool,
}

impl Escrow {
    /// 8 discriminator + 5*32 pubkeys + 2*32 hashes + 5*i64/u64 (40) + u16 + 3*u8.
    pub const SPACE: usize = 8 + 5 * 32 + 2 * 32 + 5 * 8 + 2 + 3;
}

#[derive(Accounts)]
#[instruction(job_id: [u8; 32])]
pub struct CreateEscrow<'info> {
    #[account(
        init,
        payer = client,
        space = Escrow::SPACE,
        seeds = [b"escrow", client.key().as_ref(), job_id.as_ref()],
        bump
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(
        init,
        payer = client,
        token::mint = token_mint,
        token::authority = escrow,
        seeds = [b"vault", escrow.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, token::TokenAccount>,

    #[account(mut)]
    pub client: Signer<'info>,

    /// CHECK: verified to equal `escrow.verifier` by the client/API and
    /// enforced by address checks in `settle_pass` signer constraints.
    pub verifier: UncheckedAccount<'info>,

    /// CHECK: fee recipient wallet; its ATA is supplied at settlement.
    pub treasury: UncheckedAccount<'info>,

    pub token_mint: Account<'info, token::Mint>,

    #[account(mut, token::mint = token_mint, token::authority = client)]
    pub client_token_account: Account<'info, token::TokenAccount>,

    pub token_program: Program<'info, token::Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimJob<'info> {
    #[account(
        mut,
        seeds = [b"escrow", escrow.client.as_ref(), escrow.job_id.as_ref()],
        bump = escrow.bump
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(mut)]
    pub contractor: Signer<'info>,
}

#[derive(Accounts)]
pub struct ReleaseClaim<'info> {
    #[account(
        mut,
        seeds = [b"escrow", escrow.client.as_ref(), escrow.job_id.as_ref()],
        bump = escrow.bump
    )]
    pub escrow: Account<'info, Escrow>,

    pub contractor: Signer<'info>,
}

#[derive(Accounts)]
pub struct SettlePass<'info> {
    #[account(
        mut,
        close = client,
        seeds = [b"escrow", escrow.client.as_ref(), escrow.job_id.as_ref()],
        bump = escrow.bump,
        constraint = escrow.verifier == verifier.key() @ EscrowError::UnauthorizedVerifier,
        constraint = escrow.contractor != Pubkey::default() @ EscrowError::NoContractor
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(mut)]
    pub vault: Account<'info, token::TokenAccount>,

    #[account(constraint = token_mint.key() == escrow.token_mint @ EscrowError::InvalidMint)]
    pub token_mint: Account<'info, token::Mint>,

    /// The verifier signer service (API worker key). Only it may settle.
    #[account(mut)]
    pub verifier: Signer<'info>,

    /// CHECK: address pinned to `escrow.contractor` by constraint below.
    #[account(mut, constraint = contractor.key() == escrow.contractor @ EscrowError::NotClaimant)]
    pub contractor: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = verifier,
        associated_token::mint = token_mint,
        associated_token::authority = contractor
    )]
    pub contractor_token_account: Account<'info, token::TokenAccount>,

    /// CHECK: address pinned to `escrow.treasury` by constraint below.
    #[account(mut, constraint = treasury.key() == escrow.treasury @ EscrowError::UnauthorizedTreasury)]
    pub treasury: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = verifier,
        associated_token::mint = token_mint,
        associated_token::authority = treasury
    )]
    pub treasury_token_account: Account<'info, token::TokenAccount>,

    /// CHECK: pinned to `escrow.client` by constraint below; receives rent
    /// from the closed escrow and vault accounts.
    #[account(mut, constraint = client.key() == escrow.client @ EscrowError::UnauthorizedClient)]
    pub client: UncheckedAccount<'info>,

    pub token_program: Program<'info, token::Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RefundExpired<'info> {
    #[account(
        mut,
        close = client,
        seeds = [b"escrow", escrow.client.as_ref(), escrow.job_id.as_ref()],
        bump = escrow.bump,
        constraint = client.key() == escrow.client @ EscrowError::UnauthorizedClient
    )]
    pub escrow: Account<'info, Escrow>,

    #[account(mut)]
    pub vault: Account<'info, token::TokenAccount>,

    #[account(constraint = token_mint.key() == escrow.token_mint @ EscrowError::InvalidMint)]
    pub token_mint: Account<'info, token::Mint>,

    /// CHECK: pinned to `escrow.client`; receives the refund + rent.
    #[account(mut)]
    pub client: UncheckedAccount<'info>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = token_mint,
        associated_token::authority = client
    )]
    pub client_token_account: Account<'info, token::TokenAccount>,

    /// Anyone may crank the refund after the deadline.
    #[account(mut)]
    pub caller: Signer<'info>,

    pub token_program: Program<'info, token::Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[event]
pub struct EscrowCreated {
    pub escrow: Pubkey,
    pub client: Pubkey,
    pub verifier: Pubkey,
    pub job_id: [u8; 32],
    pub amount: u64,
    pub deadline: i64,
    pub spec_hash: [u8; 32],
}

#[event]
pub struct JobClaimed {
    pub escrow: Pubkey,
    pub contractor: Pubkey,
    pub lock_expires_at: i64,
}

#[event]
pub struct ClaimReleased {
    pub escrow: Pubkey,
    pub contractor: Pubkey,
}

#[event]
pub struct EscrowSettled {
    pub escrow: Pubkey,
    pub contractor: Pubkey,
    pub payout: u64,
    pub fee: u64,
}

#[event]
pub struct EscrowRefunded {
    pub escrow: Pubkey,
    pub client: Pubkey,
    pub amount: u64,
}

#[error_code]
pub enum EscrowError {
    #[msg("Amount must be greater than zero")]
    InvalidAmount,
    #[msg("Fee exceeds maximum of 1000 bps (10%)")]
    FeeTooHigh,
    #[msg("Deadline has passed")]
    DeadlinePassed,
    #[msg("Invalid lock duration")]
    InvalidLockDuration,
    #[msg("Invalid token mint")]
    InvalidMint,
    #[msg("Job is already claimed")]
    JobAlreadyClaimed,
    #[msg("Signer is not the active contractor")]
    NotClaimant,
    #[msg("No contractor has claimed this job")]
    NoContractor,
    #[msg("Claim lock has expired")]
    LockExpired,
    #[msg("Escrow is not refundable yet (deadline not reached)")]
    NotExpired,
    #[msg("Escrow has already been settled")]
    AlreadySettled,
    #[msg("Signer is not the designated verifier")]
    UnauthorizedVerifier,
    #[msg("Treasury does not match escrow record")]
    UnauthorizedTreasury,
    #[msg("Client does not match escrow record")]
    UnauthorizedClient,
    #[msg("Arithmetic overflow")]
    Overflow,
}
