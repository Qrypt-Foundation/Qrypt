import type { Address, Hex } from "viem"
export type Currency = { address: Address; symbol: string; decimals: number }
export type Mint = { kind: "mint"; token: Currency; value: bigint }
export type Payment = { kind: "send"; to: Address; value: bigint; token?: Currency; sponsored?: boolean }
export type Swap = {
  kind: "swap"
  value: bigint
  input?: Currency
  output?: Currency
  expected: bigint
  minimum: bigint
  deadline: bigint
}
/** Approve a message hash onchain, so the account's ERC-1271 check accepts it. */
export type Approval = { kind: "sign"; digest: Hex }
/** Move test ETH from a first-release (v1) account to the same key's upgraded account. */
export type Move = { kind: "move"; to: Address; value: bigint }
