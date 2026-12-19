import { encodeFunctionData, erc20Abi, isHex, parseAbi, size, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { PK_LEN } from "../../packages/lean/hegota/protocol.js"
import { CREATE2_DEPLOYER, deployCalldataV3, identityV3 } from "../../packages/protocol/src/hegota-account/v3.js"
import { json } from "./_account-auth.js"
import { chain, client, eoaFees, nonceRace, walletFor } from "./_chain.js"
import { clientIp, limited, ONBOARD_LIMIT_MESSAGE, onboardLimit, onboardingsToday, recordOnboarding } from "./_limits.js"

const STARTER_USDC = 100_000_000n
/** The reference client measures a v3 deploy at 762,098 (703,800 of it state gas: code deposit and two fresh slots). */
const DEPLOY_GAS_FLOOR = 1_200_000n
const MINT_GAS_FLOOR = 300_000n
const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

/** One onboarding at a time per instance: they share the EOA's nonce. */
let queue: Promise<unknown> = Promise.resolve()
const serially = <T>(job: () => Promise<T>): Promise<T> => {
  const run = queue.then(job, job)
  queue = run.catch(() => undefined)
  return run
}

/** The starter grant alone, for an account that exists but holds no test USDC (a restore after a sweep). */
async function mintOnly(operatorKey: Hex, account: Address): Promise<void> {
  const wallet = walletFor(operatorKey)
  const data = encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, STARTER_USDC] })
  const gas = await client.estimateGas({ account: privateKeyToAccount(operatorKey).address, to: chain.usdc, data }).then((g) => (g * 3n) / 2n, () => MINT_GAS_FLOOR)
  for (let attempt = 0; ; attempt++) {
    const [fees, nonce] = await Promise.all([eoaFees(), client.getTransactionCount({ address: privateKeyToAccount(operatorKey).address, blockTag: "pending" })])
    try {
      const hash = await wallet.sendTransaction({ to: chain.usdc, data, gas: gas > MINT_GAS_FLOOR ? gas : MINT_GAS_FLOOR, nonce, ...fees })
      const r = await client.waitForTransactionReceipt({ hash, pollingInterval: 2_000, timeout: 180_000 })
      if (r.status !== "success") throw Error(`minting the starter USDC reverted (${hash})`)
      return
    } catch (err) {
      if (attempt < 2 && nonceRace(err)) continue
      throw err
    }
  }
}

const usdcOf = (account: Address) => client.readContract({ address: chain.usdc, abi: erc20Abi, functionName: "balanceOf", args: [account] })
const hasCode = async (account: Address) => ((await client.getCode({ address: account })) ?? "0x") !== "0x"

async function deployAndMint(operatorKey: Hex, account: Address, pk: Hex): Promise<{ created: boolean }> {
  const operator = privateKeyToAccount(operatorKey)
  const wallet = walletFor(operatorKey)
  const data = deployCalldataV3(pk)
  const mintData = encodeFunctionData({ abi: mintAbi, functionName: "mint", args: [account, STARTER_USDC] })
  const gasFor = async (to: Address, input: Hex, floor: bigint) => {
    const estimate = await client.estimateGas({ account: operator.address, to, data: input }).catch(() => 0n)
    return estimate * 3n / 2n > floor ? estimate * 3n / 2n : floor
  }
  const [deployGas, mintGas] = await Promise.all([gasFor(CREATE2_DEPLOYER, data, DEPLOY_GAS_FLOOR), gasFor(chain.usdc, mintData, MINT_GAS_FLOOR)])

  for (let attempt = 0; ; attempt++) {
    const [fees, nonce] = await Promise.all([eoaFees(), client.getTransactionCount({ address: operator.address, blockTag: "pending" })])
    try {
      // Both go out together and usually share a block; the mint is harmless if the deploy loses a race (open test token).
      const deployHash = await wallet.sendTransaction({ to: CREATE2_DEPLOYER, data, gas: deployGas, nonce, ...fees })
      const mintHash = await wallet.sendTransaction({ to: chain.usdc, data: mintData, gas: mintGas, nonce: nonce + 1, ...fees })
      const [deployed, minted] = await Promise.all([
        client.waitForTransactionReceipt({ hash: deployHash, pollingInterval: 2_000, timeout: 180_000 }),
        client.waitForTransactionReceipt({ hash: mintHash, pollingInterval: 2_000, timeout: 180_000 }),
      ])
      if (deployed.status !== "success") {
        // Someone deployed this account between our check and our transaction.
        if (((await client.getCode({ address: account })) ?? "0x") !== "0x") return { created: false }
        throw Error(`account deployment reverted (${deployHash})`)
      }
      if (minted.status !== "success") throw Error(`minting the starter USDC reverted (${mintHash})`)
      return { created: true }
    } catch (err) {
      // A nonce taken by another instance's onboarding: read it again and retry.
      if (attempt < 2 && nonceRace(err)) continue
      throw err
    }
  }
}

/**
 * POST { pk: 0x<40-byte leanSPHINCS public key> } -> { account, created }.
 * The v3 account's address is fixed by its first key (CREATE2 through the Arachnid deployer, `identityV3`), so the wallet
 * already knows it. This deploys it with a plain EIP-1559 transaction (the devnet-1 public mempool admits no deploy frame)
 * and mints it 100 test USDC, from a devnet-only operator key (ONBOARD_KEY). No ETH is given on purpose: the account pays
 * its gas in USDC through /api/sponsor, or /api/station when the sponsor's pay frame is not admitted. Idempotent: an address that already has code returns `created: false`.
 * If it holds no test USDC (a restore after a sweep), it gets the starter grant again, counted against the same limit. A network (IP address) may create ONBOARD_IP_LIMIT (default 5) new wallets a UTC day; the next one gets
 * 429 `{ error, code: "onboard-limit" }`. An account that already holds test USDC never counts against it.
 */
export async function POST(request: Request): Promise<Response> {
  const operatorKey = process.env.ONBOARD_KEY as Hex | undefined
  if (!operatorKey) return json({ error: "onboarding is not configured (ONBOARD_KEY)" }, 500)
  if (privateKeyToAccount(operatorKey).address.toLowerCase() !== chain.onboard.toLowerCase()) {
    return json({ error: "the onboarding key does not match the deployment" }, 500)
  }
  let pk: unknown
  try {
    pk = ((await request.json()) as { pk?: unknown }).pk
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  if (!isHex(pk) || size(pk) !== PK_LEN) return json({ error: `pk must be ${PK_LEN} bytes of hex` }, 400)

  const { address: account } = identityV3(pk)
  const ip = clientIp(request)
  try {
    if ((await hasCode(account)) && (await usdcOf(account)) > 0n) return json({ account, created: false })
    const created = await serially(async () => {
      // Another request for this key may have finished while this one waited its turn.
      if (await hasCode(account)) {
        if ((await usdcOf(account)) > 0n) return { created: false }
        if ((await onboardingsToday(ip)) >= onboardLimit()) return null
        await mintOnly(operatorKey, account)
        await recordOnboarding(ip, account)
        return { created: false }
      }
      if ((await onboardingsToday(ip)) >= onboardLimit()) return null
      const result = await deployAndMint(operatorKey, account, pk)
      if (result.created) await recordOnboarding(ip, account)
      return result
    })
    if (!created) return limited(ONBOARD_LIMIT_MESSAGE, "onboard-limit", 429)
    return json({ account, created: created.created })
  } catch (err) {
    return json({ error: `account creation failed: ${(err as Error).message.split("\n")[0]}` }, 502)
  }
}
