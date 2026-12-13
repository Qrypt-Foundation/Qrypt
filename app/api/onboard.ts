import { encodeFunctionData, isHex, parseAbi, type Hex } from "viem"
import { accountAddress, accountInitcode, accountSalt, create2Frame, frame, Mode, rpc, sendEoaTx } from "../../packages/frametx/src/index.js"
import { chain } from "./_chain.js"
import { json } from "./_account-auth.js"

const STARTER_USDC = 100_000_000n
/** 33 storage writes plus about 1.1 kB of code deposit, both paid from execution gas on Daisugi. */
const ACCOUNT_DEPLOY_GAS = 2_000_000n
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

/**
 * POST { pubkey: 0x<1024-byte NTT-domain Falcon key> } -> { account, created }.
 * The account address is fixed by the key (CREATE2), so the wallet already knows it. This deploys the account and mints it
 * test USDC, paid by a devnet-only operator key (ONBOARD_KEY). Idempotent: an account that already has code is returned
 * as is.
 */
export async function POST(request: Request): Promise<Response> {
  const operatorKey = process.env.ONBOARD_KEY as Hex | undefined
  if (!operatorKey) return json({ error: "onboarding is not configured (ONBOARD_KEY)" }, 500)
  let pubkey: unknown
  try {
    pubkey = ((await request.json()) as { pubkey?: unknown }).pubkey
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (!isHex(pubkey) || pubkey.length !== 2 + 2 * 1024) return json({ error: "pubkey must be 1024 bytes of hex" }, 400)

  const account = accountAddress(chain.accountCode, chain.verifier, pubkey)
  if ((await rpc<Hex>(chain.rpc, "eth_getCode", [account, "latest"])) !== "0x") return json({ account, created: false })

  try {
    const { hash, receipt } = await sendEoaTx(chain.rpc, chain.chainId, operatorKey, [
      create2Frame(accountSalt(pubkey), accountInitcode(chain.accountCode, chain.verifier, pubkey), ACCOUNT_DEPLOY_GAS),
      frame(Mode.SENDER, {
        target: chain.usdc,
        execution: 80_000n,
        data: encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, STARTER_USDC] }),
      }),
    ])
    const failed = (receipt.frameReceipts ?? []).findIndex((f) => BigInt(f.status) !== 1n)
    if (failed !== -1) return json({ error: `account creation failed in frame ${failed} (${hash})` }, 502)
  } catch (err) {
    return json({ error: `account creation failed: ${(err as Error).message.split("\n")[0]}` }, 502)
  }
  return json({ account, created: true })
}
