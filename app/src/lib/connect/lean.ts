import {
  decodeFunctionData,
  encodeFunctionData,
  formatUnits,
  hashMessage,
  hashTypedData,
  hexToString,
  isAddress,
  isAddressEqual,
  isHex,
  parseAbi,
  size,
  type Hex,
  type TypedDataDefinition, type Address } from "viem"
import type { QryptRequest } from "./protocol"
import { describeTypedData } from "./typed-data"
import type { View } from "../wallet/driver"
import { feeLine } from "../hegota/payment"
import { hegota } from "../../../../packages/protocol/src/hegota-network"

const calls = parseAbi(["function transfer(address,uint256)", "function mint(address,uint256)"])

/** What the approval page shows and does. `approve` returns the JSON-RPC result. */
export type Reviewed = { title: string; text: string; warning?: string; approve: () => Promise<unknown> }

/** What a request to connect says. None of it comes from the chain, so it can be read while the account is checked. */
export const CONNECT = { title: "Connect", text: "Share this address with the site." }

const printable = (text: string) =>
  [...text].every((c) => {
    const n = c.charCodeAt(0)
    return !(n < 9 || n === 11 || n === 12 || (n >= 14 && n < 32) || n === 0xfffd)
  })

/** Shows UTF-8 text as text and anything else as the raw hex it is, with a warning. */
function readable(raw: string): { text: string; warning?: string } {
  if (!isHex(raw)) return { text: raw }
  // 32 bytes is the size of a hash, which can stand for anything, whatever its bytes happen to spell.
  if (size(raw) === 32)
    return {
      text: raw,
      warning: "This is 32 bytes of data, the size of a hash. Qrypt cannot show what it means, and it could stand for a payment or a permission. Sign it only if you trust this site completely.",
    }
  try {
    const text = hexToString(raw)
    if (printable(text)) return { text }
  } catch {
    /* Not text. */
  }
  return { text: raw, warning: "This is data, not text. Qrypt cannot show what it means. Sign it only if you trust this site completely." }
}

/**
 * Signing a message costs one transaction: the account records its approval of the hash onchain, and the app checks it
 * with ERC-1271. If the account already approved this exact hash, there is nothing to send.
 */
async function reviewDigest(view: View, digest: Hex, lines: string[], warning?: string): Promise<Reviewed> {
  const approval = await view.approval(digest)
  return {
    title: "Sign message",
    warning,
    text: [
      ...lines,
      ...(approval
        ? ["Signing records your approval onchain in one transaction, so the app can check it.", feeLine(approval)]
        : ["This account already approved this exact message onchain. Nothing is sent and there is no fee."]),
    ].join("\n\n"),
    approve: () => view.signMessage(digest),
  }
}

function same(a: unknown, address: Address) {
  if (typeof a !== "string" || !isAddress(a) || !isAddressEqual(a, address))
    throw Error("Select the account requested by this app.")
}
/** Refuses a request for another account than the open one, before anything is done for it. */
export function checkAccount({ method, params }: QryptRequest, view: View) {
  if (method === "eth_requestAccounts") return
  const [first, second] = params
  same(method === "personal_sign" ? second : method === "eth_sendTransaction" ? (first as { from?: unknown } | undefined)?.from : first, view.account.address)
}

export async function reviewLean(req: QryptRequest, view: View): Promise<Reviewed> {
  const { address } = view.account
  const check = (a: unknown) => same(a, address)
  const [first, second] = req.params
  if (req.method === "eth_requestAccounts")
    return { ...CONNECT, approve: async () => [address] }
  if (req.method === "personal_sign") {
    check(second)
    if (typeof first !== "string") throw Error("Invalid message.")
    const digest = hashMessage(isHex(first) ? { raw: first } : first)
    const { text, warning } = readable(first)
    return reviewDigest(view, digest, ["Sign this message", text], warning)
  }
  if (req.method === "eth_signTypedData_v4") {
    check(first)
    let typed: TypedDataDefinition
    try {
      typed = (typeof second === "string" ? JSON.parse(second) : second) as TypedDataDefinition
    } catch {
      throw Error("Invalid typed data.")
    }
    if (!typed || typeof typed.primaryType !== "string" || !typed.types || !typed.message) throw Error("Invalid typed data.")
    const { lines, warning } = describeTypedData(typed, address)
    return reviewDigest(view, hashTypedData(typed), lines, warning)
  }
  if (req.method !== "eth_sendTransaction") throw Error("Unsupported wallet request.")
  const tx = first as { from: string; to: string; chainId?: string; data?: string; input?: string; value?: string }
  check(tx?.from)
  if (!isAddress(tx.to) || (tx.chainId != null && BigInt(tx.chainId) !== hegota.chainId))
    throw Error("Invalid destination or network.")
  if (tx.data && tx.input && tx.input !== tx.data) throw Error("Ambiguous calldata.")
  const data = tx.data ?? tx.input ?? "0x"
  const value = BigInt(tx.value ?? 0)
  // The driver pays the fee in the account's test ETH, or has the sponsor cover what is missing, repaid in test USDC.
  const prepare = () => {
    if (data === "0x") return view.payment(tx.to as `0x${string}`, value)
    if (!isHex(data) || value !== 0n) throw Error("Only ETH payments and supported token calls are enabled.")
    const asset = view.holdings.find((t) => isAddressEqual(t.address, tx.to as `0x${string}`))
    if (!asset) throw Error("Unsupported token contract.")
    const { functionName, args } = decodeFunctionData({ abi: calls, data })
    if (encodeFunctionData({ abi: calls, functionName, args }) !== data.toLowerCase()) throw Error("Unexpected token calldata.")
    if (functionName === "transfer") return view.payment(args[0], args[1], asset.address)
    check(args[0])
    return view.mint(asset.address, args[1])
  }
  const review = await prepare()
  const intent = review.intent
  if (intent.kind !== "send" && intent.kind !== "mint") throw Error("Unsupported call.")
  const text = [
    intent.kind === "mint" ? "Mint test tokens to this account" : "Send to " + intent.to,
    formatUnits(intent.value, intent.token?.decimals ?? 18) + " " + (intent.token ? (intent.token.symbol === "USDC" ? "test USDC" : intent.token.symbol) : "test ETH"),
    feeLine(review),
    !view.state.deployed && "Your account is created on the network first, which takes about 15 seconds more.",
  ]
    .filter(Boolean)
    .join("\n")
  return { title: "Sign and send", text, approve: review.approve }
}
