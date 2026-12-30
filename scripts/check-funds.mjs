// Is the network Qrypt runs on alive, is it still the same one, and do Qrypt's two wallets hold enough test ETH? Reads the
// public RPC only: no key, no dependency. .github/workflows/watch.yml runs it once a day, and GitHub mails its author when it fails.
//   node scripts/check-funds.mjs
import { readFileSync } from "node:fs"

const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"))
const { active, networks } = json("packages/protocol/src/networks.json")
const network = networks[active]
const { sponsor, onboard } = json("deployments/current.json")
/** A day of the sponsor's budget (SPONSOR_DAILY_CAP_WEI), and about 900 new wallets. */
const LEAST = 5n * 10n ** 16n

async function read(method, params) {
  for (let attempt = 1; ; attempt++)
    try {
      const res = await fetch(network.rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      })
      const body = await res.json()
      if (body.error || body.result === undefined) throw Error(body.error?.message ?? `HTTP ${res.status}`)
      return body.result
    } catch (e) {
      if (attempt === 3) throw Error(`${network.rpc} does not answer ${method}: ${e.message}`)
      await new Promise((r) => setTimeout(r, 5_000))
    }
}

const problems = []
const [genesis, head] = await Promise.all([read("eth_getBlockByNumber", ["0x0", false]), read("eth_getBlockByNumber", ["latest", false])])
if (genesis.hash !== network.genesisHash) problems.push(`${active} was started again with another genesis. Follow "Switch the network" in docs/runbook.md with --refill`)
const age = Math.round(Date.now() / 1000 - Number(head.timestamp))
if (age > 600) problems.push(`the last block of ${active} is ${age} seconds old`)
for (const [name, address] of Object.entries({ sponsor, onboard })) {
  const wei = BigInt(await read("eth_getBalance", [address, "latest"]))
  console.log(`${name.padEnd(8)} ${address} holds ${Number(wei) / 1e18} test ETH`)
  if (wei < LEAST) problems.push(`the ${name} wallet ${address} is low. Fund it at ${network.faucet}`)
}
for (const p of problems) console.log(`::error::${p}`)
console.log(problems.length ? "FAIL" : `PASS ${active} is alive, ${age} s since the last block`)
process.exit(problems.length ? 1 : 0)
