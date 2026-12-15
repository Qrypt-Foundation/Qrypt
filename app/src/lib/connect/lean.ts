import {
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  hashMessage,
  hashTypedData,
  hexToString,
  isAddress,
  isAddressEqual,
  isHex,
  parseAbi,
  type Hex,
  type TypedDataDefinition,
} from "viem"
import type { QryptRequest } from "./protocol"
import type { Review, View } from "../wallet/driver"
import { hegota } from "../../../../packages/protocol/src/hegota-network"

const calls = parseAbi(["function transfer(address,uint256)", "function mint(address,uint256)"])

/** What the approval page shows and does. `approve` returns the JSON-RPC result. */
export type Reviewed = { title: string; text: string; approve: () => Promise<unknown> }

/** The network fee line shared by every request that sends a transaction. */
export function feeText(review: Pick<Review, "sponsorFee" | "maximumFee">) {
  return review.sponsorFee !== undefined
    ? "Network fee " +
        formatUnits(review.sponsorFee, 6) +
        " test USDC, repaid to Qrypt's gas sponsor because this account cannot pay gas in test ETH. It is charged even if the rest fails."
    : "Maximum network fee " + formatEther(review.maximumFee) + " test ETH"
}

const printable = (text: string) =>
  [...text].every((c) => {
    const n = c.charCodeAt(0)
    return !(n < 9 || n === 11 || n === 12 || (n >= 14 && n < 32) || n === 0xfffd)
  })

/** Shows UTF-8 text as text and anything else as the raw hex it is. */
function readable(raw: string) {
  if (!isHex(raw)) return raw
  try {
    const text = hexToString(raw)
    return printable(text) ? text : raw
  } catch {
    return raw
  }
}

/**
 * Signing a message costs one transaction: the account records its approval of the hash onchain, and the app checks it
 * with ERC-1271. If the account already approved this exact hash, there is nothing to send.
 */
async function reviewDigest(view: View, digest: Hex, lines: string[]): Promise<Reviewed> {
  const approval = await view.approval(digest)
  return {
    title: "Sign message",
    text: [
      ...lines,
      ...(approval
        ? ["Signing records your approval onchain in one transaction, so the app can check it.", feeText(approval)]
        : ["This account already approved this exact message onchain. Nothing is sent and there is no fee."]),
    ].join("\n\n"),
    approve: () => view.signMessage(digest),
  }
}

export async function reviewLean(req: QryptRequest, view: View): Promise<Reviewed> {
  const { address } = view.account
  const check = (a: unknown) => {
    if (typeof a !== "string" || !isAddress(a) || !isAddressEqual(a, address))
      throw Error("Select the account requested by this app.")
  }
  const [first, second] = req.params
  if (req.method === "eth_requestAccounts")
    return { title: "Connect", text: "Share this address with the site.", approve: async () => [address] }
  if (req.method === "personal_sign") {
    check(second)
    if (typeof first !== "string") throw Error("Invalid message.")
    const digest = hashMessage(isHex(first) ? { raw: first } : first)
    return reviewDigest(view, digest, ["Sign this message", readable(first)])
  }
  if (req.method === "eth_signTypedData_v4") {
    check(first)
    let typed: TypedDataDefinition
    try {
      typed = (typeof second === "string" ? JSON.parse(second) : second) as TypedDataDefinition
    } catch {
      throw Error("Invalid typed data.")
    }
    const domain = typed?.domain as { name?: string; chainId?: number | string | bigint } | undefined
    if (!typed || typeof typed.primaryType !== "string" || !typed.types || !typed.message) throw Error("Invalid typed data.")
    if (domain?.chainId != null && BigInt(domain.chainId) !== hegota.chainId)
      throw Error("This message is for another network.")
    const digest = hashTypedData(typed)
    return reviewDigest(view, digest, [
      "Sign " + typed.primaryType + " for " + (domain?.name ?? "an unnamed app"),
      JSON.stringify(typed.message, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2),
    ])
  }
  if (req.method !== "eth_sendTransaction") throw Error("Unsupported wallet request.")
  const tx = first as { from: string; to: string; chainId?: string; data?: string; input?: string; value?: string }
  check(tx?.from)
  if (!isAddress(tx.to) || (tx.chainId != null && BigInt(tx.chainId) !== hegota.chainId))
    throw Error("Invalid destination or network.")
  if (tx.data && tx.input && tx.input !== tx.data) throw Error("Ambiguous calldata.")
  const data = tx.data ?? tx.input ?? "0x"
  const value = BigInt(tx.value ?? 0)
  // The driver pays the fee in test ETH when the account can, and through the sponsor in test USDC when it cannot.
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
  const review = prepare()
  const intent = review.intent
  if (intent.kind !== "send" && intent.kind !== "mint") throw Error("Unsupported call.")
  const text = [
    intent.kind === "mint" ? "Mint test tokens to this account" : "Send to " + intent.to,
    formatUnits(intent.value, intent.token?.decimals ?? 18) + " " + (intent.token ? (intent.token.symbol === "USDC" ? "test USDC" : intent.token.symbol) : "test ETH"),
    review.activates ? "Includes setting up this account." : "",
    feeText(review),
  ]
    .filter(Boolean)
    .join("\n")
  return { title: "Sign and send", text, approve: review.approve }
}
