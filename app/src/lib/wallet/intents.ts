import type { Address } from "viem"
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
