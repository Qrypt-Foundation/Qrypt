import type { Address, Hex } from "viem"
import type { VaultApi } from "@/lib/vault/core"

// Presentation gets a bound approval operation. Raw seeds, transaction encodings,
// nonce rules and signing digests stay behind the driver.
export type Account = { address: Address; keyId: Hex }
import type { Approval, Currency, Payment, Swap, Mint, Move } from "./intents"
type Intent = Mint | Payment | Swap | Approval | Move | { kind: "rotate" }
export type Activity = {
  hash: Hex
  kind: Intent["kind"]
  status: "pending" | "included" | "failed" | "unconfirmed" | "rejected"
  label: string
  block?: number
  fee?: string
  to?: Address
}
/** `sponsorFee` set: the sponsor pays the gas and the account repays it in test USDC, even if the rest fails. */
export type Review = { intent: Intent; activates: boolean; maximumFee: bigint; sponsorFee?: bigint; approve(): Promise<Hex> }
/** A signature from the account's current key for Qrypt's own APIs. No transaction. */
export type Auth = { pk: Hex; signature: Hex }
export type View = {
  account: Account
  state: { active: boolean; funds: bigint; block: number }
  attempt: Activity | null
  history: Activity[]
  transfers(): Promise<{ id: string; hash: Hex; block: number; other: Address; outgoing: boolean; label: string }[]>
  holdings: (Currency & { balance: bigint | null })[]
  swap(value: bigint, input?: Address, output?: Address): Promise<Review>
  mint(token: Address, value: bigint): Review
  saveRecovery(): Promise<void>
  /** The onchain approval of `digest` for review, or null when the account already approved it (no transaction, no fee). */
  approval(digest: Hex): Promise<Review | null>
  /** Approves `digest` onchain (one transaction, unless already approved) and returns `pk ‖ signature`. */
  signMessage(digest: Hex): Promise<Hex>
  /** Signs EIP-191 `message` with the current key, without a transaction. */
  authorize(message: string): Promise<Auth>
  /**
   * Set while the key's first-release (v1) account still holds test ETH. The view is then that account: ETH payments
   * only, and `move()` sends everything but the fee to `upgraded`.
   */
  legacy?: { upgraded: Address; move(): Review }
  payment(to: Address, value: bigint, token?: Address, sponsored?: boolean): Review
  prepareRotation(): Promise<{ account: Account; review(): Review }>
  checkProof(): Promise<void>
}
type Protection = Parameters<VaultApi["create"]>[0]
export interface WalletDriver {
  archive?: boolean
  vault: VaultApi
  network: { chainId: bigint; label: string; faucet: string; explorer: string }
  signature: string
  create(protection: Protection): Promise<void>
  recover(): Promise<void>
  restore(file: File, password: string, protection: Protection): Promise<void>
  backup(password: string, pending: boolean): Promise<void>
  verifyBackup(file: File, password: string, target: Account): Promise<void>
  refresh(local: (account: Account) => void): Promise<View>
}
