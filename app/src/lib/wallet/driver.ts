import type { Address, Hex } from "viem"
import type { Unlock, VaultApi } from "../vault/core"

/** Another device moved the account to a key this device does not hold. Only a restore brings it back here. */
export class AccountMoved extends Error {}
/** Finishing a restore now costs more, or another currency, than the user agreed to. Only `accept`, on a click, agrees to it. */
export class FeeChanged extends Error {
  accept: () => void
  constructor(message: string, accept: () => void) {
    super(message)
    this.accept = accept
  }
}

// Presentation gets a bound approval operation. Raw seeds, transaction encodings,
// nonce rules and signing digests stay behind the driver.
export type Account = { address: Address; keyId: Hex }
import type { Approval, Currency, Left, Payment, Swap, Mint, Sweep } from "./intents"
type Intent = Mint | Payment | Swap | Approval | Sweep | { kind: "rotate" }
/**
 * Who pays the network fee: the account in test ETH (`self`), the sponsor's pay frame (`sponsor`), or the account with
 * test ETH the gas station tops up (`station`). The last two repay the sponsor in test USDC.
 */
export type FeePayer = "self" | "sponsor" | "station"
export type Activity = {
  hash: Hex
  kind: Intent["kind"]
  /**
   * `delayed`: the wait ran out, but it can still land; sending again replaces it. `dropped`: final, since the account's
   * nonce moved past it without a receipt for it.
   */
  status: "pending" | "delayed" | "included" | "failed" | "unconfirmed" | "rejected" | "dropped"
  label: string
  block?: number
  fee?: string
  to?: Address
  /** How the fee was paid. Missing on entries written before account v3. */
  via?: FeePayer
  /**
   * Who may hold the signed transaction: a node or the gas station does (`held`), or may, since an answer was lost
   * (`maybe`). Unset, it has not gone out, and `why` says what the gas station answered.
   */
  seen?: "maybe" | "held"
  why?: string
  /** Of a `dropped` one: the transaction at the same nonce that a block holds. */
  instead?: Activity
  /** A sweep to an account whose recovery phrase has since been removed from this device. */
  gone?: boolean
}
/**
 * `maximumFee`: the most of its own test ETH the account spends on the fee. `sponsorFee`: the test USDC it repays the
 * sponsor for the rest, even if the transaction's other calls fail. Unset when the account pays alone.
 */
export type Review = { intent: Intent; maximumFee: bigint; sponsorFee?: bigint; payer?: FeePayer; approve(): Promise<Hex> }
/** A signature from the account's current key for Qrypt's own APIs. No transaction. */
export type Auth = { pk: Hex; signature: Hex }
/**
 * A new recovery phrase for `slot`, and the sweep that moves the current account's assets to it. Approving the review
 * stores the phrase, creates its account, and only then moves anything.
 */
export type Replacement = { slot: number; account: Address; review: Review; left: Left[] }
export type View = {
  account: Account
  /**
   * `active`: it can pay, since it holds test assets or exists. `deployed`: it exists on the network, from its first payment
   * on. Until then its address has no code, which the public faucet asks for. `time`: when `block` was made, by this device's
   * clock.
   */
  state: { active: boolean; deployed: boolean; funds: bigint; block: number; time: number }
  /** Qrypt has moved to another network since this page or extension was built. */
  outdated?: boolean
  /** Set until the account can pay: whether onboarding is running, and why it last failed. */
  setup: { running: boolean; error?: string; retry(): Promise<void> } | null
  /**
   * Set after a restore of an account that does not exist yet. Another device may hold its key, so before it pays, `finish`
   * creates it, and the next refresh reports `securing`, which moves it to a fresh key for `fee` at most. The user agrees first.
   */
  restore: { fee: string; problem?: undefined; finish(): Promise<void> } | { problem: string } | null
  attempt: Activity | null
  history: Activity[]
  transfers(): Promise<{ id: string; hash: Hex; block: number; other: Address; outgoing: boolean; label: string }[]>
  holdings: (Currency & { balance: bigint | null })[]
  swap(value: bigint, input?: Address, output?: Address): Promise<Review>
  mint(token: Address, value: bigint): Promise<Review>
  /** Asks Qrypt for a little test ETH. The network's own faucet refuses accounts like these. Resolves once it is on its way. */
  testEth(): Promise<void>
  /** Stores the phrase's entropy under this device's passkey, in Qrypt's recovery service. */
  saveRecovery(): Promise<void>
  /** The 24 words, for an owner who gives the password or passkey again. */
  phrase(unlock: Unlock): Promise<string>
  /** True after a restore until the account has moved to a fresh key index. Payments are refused meanwhile. */
  securing: boolean
  /** Rotates to the next key index and waits for it to land. */
  secure(): Promise<void>
  /** The key is close to its signing limit, so the user should rotate it. */
  rotateSoon: boolean
  /** Rotate key: the account keeps its address and moves to the next key of the same phrase. */
  rotate(): Promise<Review>
  /** Replace recovery phrase: stores the new phrase as another account, then reviews the sweep into it. */
  replace(phrase: string): Promise<Replacement>
  /** A replacement that has not finished, to continue. `sent`: its sweep is on its way. */
  move: { slot: number; sent: boolean; resume(): Promise<Replacement> } | null
  /** The onchain approval of `digest` for review, or null when the account already approved it (no transaction, no fee). */
  approval(digest: Hex): Promise<Review | null>
  /** Approves `digest` onchain (one transaction, unless already approved) and returns `pk ‖ signature`. */
  signMessage(digest: Hex): Promise<Hex>
  /** Signs EIP-191 `message` with the current key, without a transaction. */
  authorize(message: string): Promise<Auth>
  payment(to: Address, value: bigint, token?: Address): Promise<Review>
  checkProof(): Promise<void>
}
type Protection = Parameters<VaultApi["create"]>[0]
export interface WalletDriver {
  archive?: boolean
  vault: VaultApi
  network: { chainId: bigint; label: string; faucet: string; explorer: string }
  signature: string
  /** Stores a new wallet from a recovery phrase the user has already verified, and opens it. */
  create(phrase: string, protection: Protection): Promise<void>
  /**
   * Restores every account of the phrases saved under a passkey. An account this device already holds takes its old slot
   * back, so no dead one stays behind. Resolves to the slot to open, the only one left unlocked.
   */
  recover(): Promise<number>
  /** The same for every account of a recovery phrase. */
  restore(phrase: string, protection: Protection): Promise<number>
  /** After `AccountMoved`: brings the open account back to this device from the phrase its vault still holds. */
  reclaim?(): Promise<void>
  /** The saved accounts that share the open one's recovery phrase, itself included, and what removing them leaves undone. */
  removal?(): { accounts: number[]; warnings: string[] }
  /**
   * Deletes those accounts from this device, locked or not, and resolves to their addresses. Only their recovery phrase or
   * passkey recovery returns them. Refuses when a warning holds that the user has not `agreed` to.
   */
  remove?(agreed: string[]): Promise<Address[]>
  /** Account N+1 of the open wallet's phrase, in a new slot, the only one left unlocked. Resolves to the slot's number. */
  addAccount?(): Promise<number>
  /** `local` runs before anything is read from the network. `unfinished`: a restore that has not moved to a fresh key yet. */
  refresh(local: (account: Account, unfinished: boolean) => void): Promise<View>
  /** Daisugi's encrypted backup file. Hegotá wallets restore from the recovery phrase instead. */
  archiveBackup?: {
    restore(file: File, password: string, protection: Protection): Promise<void>
    backup(password: string, pending: boolean): Promise<void>
    verify(file: File, password: string, target: Account): Promise<void>
  }
}
