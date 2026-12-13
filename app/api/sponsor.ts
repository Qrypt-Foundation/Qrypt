import lean from "../src/lib/lean/account.json" with { type: "json" }
import { isHex, type Hex } from "viem"
import { decodeTx, rpcChainReads, sponsorSign } from "../../packages/frametx/src/index.js"
import { chain } from "./_chain.js"
import { json } from "./_account-auth.js"

const policy = {
  chainId: chain.chainId,
  sponsor: chain.sponsor,
  usdc: chain.usdc,
  usdcPerEth: chain.usdcPerEth,
  accountCodeHash: chain.accountCodeHash,
  lean: {runtimePrefix:lean.runtime as Hex,signatureBytes:7740},
  maxFeePerGasCap: 10n ** 10n,
}

/**
 * POST { tx: 0x06… } -> { signature, fee }.
 * The gas sponsor pays a Qrypt account's gas in ETH and is repaid in USDC by the transaction's third frame. It signs only
 * if that repayment covers the quote and the account holds the USDC (packages/frametx/src/sponsor.ts). The wallet adds
 * the signature at index 1 and submits the transaction itself.
 */
export async function POST(request: Request): Promise<Response> {
  const key = process.env.SPONSOR_KEY as Hex | undefined
  if (!key) return json({ error: "the gas sponsor is not configured (SPONSOR_KEY)" }, 500)
  let raw: unknown
  try {
    raw = ((await request.json()) as { tx?: unknown }).tx
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (!isHex(raw)) return json({ error: "tx must be a hex-encoded frame transaction" }, 400)
  let tx
  try {
    tx = decodeTx(raw)
  } catch (err) {
    return json({ error: (err as Error).message }, 400)
  }
  const result = await sponsorSign(tx, policy, rpcChainReads(chain.rpc, chain.usdc), key)
  if (!result.ok) return json({ error: result.reason }, 422)
  return json({ signature: result.signature, fee: result.fee.toString() })
}
