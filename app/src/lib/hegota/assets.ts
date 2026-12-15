import { formatUnits, getAddress, isAddressEqual, type Address } from "viem"
import deployment from "../../../../deployments/705632405.json"
import { hegota } from "../../../../packages/protocol/src/hegota-network"
import type { UniswapDeployment } from "../uniswap-v4"
import type { Currency } from "../wallet/intents"

if (BigInt(deployment.chainId) !== hegota.chainId)
  throw Error("Deployment network mismatch")

export const usdc: Currency = {
  address: getAddress(deployment.usdc),
  symbol: "USDC",
  decimals: 6,
}
export const tokens: Currency[] = [
  usdc,
  ...deployment.tokens.map((t) => ({
    address: getAddress(t.address),
    symbol: t.symbol,
    decimals: t.decimals,
  })),
]
export const sponsorTerms = {
  sponsor: getAddress(deployment.sponsor),
  usdc: usdc.address,
  usdcPerEth: BigInt(deployment.usdcPerEth),
}
export const uniswap = deployment.uniswap as UniswapDeployment
/** EIP-7708: every ETH movement logs `Transfer(from, to, value)` from this address. */
export const ETH_LOGGER: Address = "0xfffffffffffffffffffffffffffffffffffffffe"

export function token(address: Address) {
  const found = tokens.find((t) => isAddressEqual(t.address, address))
  if (!found) throw Error("Unsupported token on this network.")
  return found
}
export const amount = (value: bigint, asset?: Currency) =>
  formatUnits(value, asset?.decimals ?? 18) + " " + (asset?.symbol ?? "ETH")
