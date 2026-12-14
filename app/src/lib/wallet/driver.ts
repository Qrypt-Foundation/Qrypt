import type { Address, Hex } from "viem"
import type { VaultApi } from "@/lib/vault/core"

// Presentation gets a bound approval operation. Raw seeds, transaction encodings,
// nonce rules and signing digests stay behind the driver.
export type Account = { address: Address; keyId: Hex }
import type { Currency, Payment, Swap, Mint } from "./intents"
type Intent = Mint | Payment | Swap | { kind: "rotate" }
export type Activity = {
  hash: Hex
  kind: Intent["kind"]
  status: "pending" | "included" | "failed" | "unconfirmed" | "rejected"
  label: string
  block?: number
  fee?: string
  to?: Address
}
export type Review = { intent: Intent; activates: boolean; maximumFee: bigint; sponsorFee?: bigint; approve(): Promise<Hex> }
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
  signMessage(digest: Hex): Promise<Hex>
  payment(to: Address, value: bigint, token?: Address, sponsored?: boolean): Review
  prepareRotation(): Promise<{ account: Account; review(): Review }>
  checkProof(): Promise<void>
}
type Protection = Parameters<VaultApi["create"]>[0]
export interface WalletDriver {
  nativeProof?:boolean
  archive?:boolean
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
