import {
  decodeFunctionData,
  encodeFunctionData,
  formatEther,
  formatUnits,
  isAddress,
  isAddressEqual,
  isHex,
  parseAbi,
} from "viem"
import type { QryptRequest } from "./protocol"
import type { View } from "../wallet/driver"
import { hegota } from "../../../../packages/protocol/src/hegota-network"

const calls = parseAbi(["function transfer(address,uint256)", "function mint(address,uint256)"])
export function reviewLean(req: QryptRequest, view: View) {
  const { address } = view.account
  const check = (a: unknown) => {
    if (typeof a !== "string" || !isAddress(a) || !isAddressEqual(a, address))
      throw Error("Select the account requested by this app.")
  }
  const [first] = req.params
  if (req.method === "eth_requestAccounts")
    return { title: "Connect", text: "Share this address with the site.", approve: async () => [address] }
  if(req.method==="personal_sign"||req.method==="eth_signTypedData_v4")throw Error("App signatures are unavailable on Hegotá devnet-0.")
  if (req.method !== "eth_sendTransaction") throw Error("Unsupported wallet request.")
  const tx = first as { from: string; to: string; chainId?: string; data?: string; input?: string; value?: string }
  check(tx?.from)
  if (!isAddress(tx.to) || (tx.chainId != null && BigInt(tx.chainId) !== hegota.chainId))
    throw Error("Invalid destination or network.")
  if (tx.data && tx.input && tx.input !== tx.data) throw Error("Ambiguous calldata.")
  const data = tx.data ?? tx.input ?? "0x"
  const value = BigInt(tx.value ?? 0)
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
    intent.kind === "mint" ? "Mint to this account" : "Send to " + intent.to,
    formatUnits(intent.value, intent.token?.decimals ?? 18) + " " + (intent.token?.symbol ?? "ETH"),
    intent.token?.address,
    review.activates ? "Includes activation." : "",
    "Maximum fee " + formatEther(review.maximumFee) + " ETH",
  ]
    .filter(Boolean)
    .join("\n")
  return { title: "Sign and send", text, approve: review.approve }
}
