import {
  keccak256,
  pad,
  slice,
  getAddress,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  isAddressEqual,
  toHex,
  type Address,
  type Hex,
} from "viem"
import { rpc } from "@qpay/frametx"
import deployment from "../../../../deployments/701563864.json"
import { daisugi } from "../../../../packages/protocol/src/profiles"

import type { Currency } from "../wallet/intents"

if (BigInt(deployment.chainId) !== daisugi.chainId) throw Error("Deployment network mismatch")
export const usdc = { address: deployment.usdc as Address, symbol: "USDC", decimals: 6 }
export const sponsor = deployment.sponsor as Address
export const rate = BigInt(deployment.usdcPerEth)
export const tokens: Currency[] = [usdc, ...deployment.tokens.map((t) => ({ ...t, address: t.address as Address }))]
export function token(address: Address) {
  const found = tokens.find((t) => isAddressEqual(t.address, address))
  if (!found) throw Error("Unsupported token on this network.")
  return found
}
export function amount(value: bigint, asset?: Currency) {
  return formatUnits(value, asset?.decimals ?? 18) + " " + (asset?.symbol ?? "ETH")
}
export async function holdings(NODE_RPC: string, address: Address, block: number) {
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] })
  return Promise.all(
    tokens.map(async (asset) => {
      try {
        const result = await rpc<Hex>(NODE_RPC, "eth_call", [{ to: asset.address, data }, toHex(block)])
        if (/^0x[0-9a-f]{64}$/i.test(result)) return { ...asset, balance: BigInt(result) }
      } catch {
        /* Allow native ETH payments if a token RPC fails. */
      }
      return { ...asset, balance: null }
    })
  )
}

// Load only on demand. A restored account has no local journal, but its token
// events remain available even when the Qrypt backend is down.
export async function recentTransfers(url: string, address: Address, block: number) {
  const event = keccak256(toHex("Transfer(address,address,uint256)"))
  const owner = pad(address).toLowerCase()
  const filters = [
    [event, owner],
    [event, null, owner],
  ]
  type Log = {
    address: Address
    topics: Hex[]
    data: Hex
    blockNumber: Hex
    transactionHash: Hex
    logIndex: Hex
    removed?: boolean
  }
  const pairs = await Promise.all(
    filters.map((topics) =>
      rpc<Log[]>(url, "eth_getLogs", [
        {
          address: tokens.map((t) => t.address),
          topics,
          fromBlock: toHex(Math.max(0, block - 9999)),
          toBlock: toHex(block),
        },
      ])
    )
  )
  const seen = new Set<string>()
  return pairs
    .flat()
    .sort((a, b) => Number(b.blockNumber) - Number(a.blockNumber) || Number(b.logIndex) - Number(a.logIndex))
    .flatMap((log) => {
      const id = log.transactionHash + "." + log.logIndex
      if (
        seen.has(id) ||
        log.removed ||
        log.topics.length !== 3 ||
        log.topics[0] !== event ||
        !log.topics.slice(1).some((t) => t.toLowerCase() === owner)
      )
        return []
      seen.add(id)
      const outgoing = log.topics[1].toLowerCase() === owner
      const other = getAddress(slice(log.topics[outgoing ? 2 : 1], 12))
      return [
        {
          id,
          hash: log.transactionHash,
          block: Number(log.blockNumber),
          other,
          outgoing,
          label: amount(BigInt(log.data), token(log.address)),
        },
      ]
    })
    .slice(0, 50)
}
