// The first step of `pnpm build`: decides whether this source may be built for its active network, before anything is built.
//
//   node app/scripts/check-release.mjs                 the rules for this build (VERCEL_ENV says which kind it is)
//   node app/scripts/check-release.mjs --production    the rules for a production build, whatever VERCEL_ENV says
//
// A failed production build leaves the previous deployment serving, which is what an accidental merge should do.
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"

/** The account this source builds, signs for and deploys. A network record's `account` is the one that network can run. */
export const ACCOUNT = "v3"
/**
 * The transaction rules production may sign for. packages/protocol/src/hegota.ts can know more of them. One belongs here only
 * once a reference client has accepted Qrypt's own transactions under it (spikes/hegota-client), since the EIP's vectors and
 * our tests cannot show that a network takes them.
 */
export const ENVELOPE = "8141-shake256-40-19ca3abf"

/**
 * `errors` fail every build, because the wallet and the API would refuse to start. `blockers` fail a production build only.
 * `read(path)` returns the parsed JSON file at a path from the repository root, or null if there is none.
 */
export function checkRelease(read) {
  const { active, networks } = read("packages/protocol/src/networks.json")
  const record = networks[active]
  if (!record) return { active, errors: [`networks.json makes "${active}" active but has no record of it`], blockers: [] }

  const errors = []
  for (const [field, what] of [["chainId", "chain ID"], ["genesisHash", "genesis hash"]])
    if (record[field] == null) errors.push(`${active} has no ${what}. Run: pnpm set-network ${active}`)

  if (errors.length === 0) {
    const current = read("deployments/current.json")
    const own = read(record.deploymentFile)
    const redeploy = "Run: pnpm deploy:hegota"
    if (!own) errors.push(`${active} has no deployment: ${record.deploymentFile} does not exist. ${redeploy}`)
    else if (own.chainId !== record.chainId || own.genesisHash !== record.genesisHash)
      errors.push(`${record.deploymentFile} is for chain ${own.chainId} genesis ${own.genesisHash}, but ${active} is chain ${record.chainId} genesis ${record.genesisHash}. ${redeploy}`)
    else if (!isDeepStrictEqual(current, own)) errors.push(`deployments/current.json is not a copy of ${record.deploymentFile}. Run: pnpm set-network ${active}`)
  }

  const blockers = []
  if (record.account !== ACCOUNT) blockers.push(`${active} runs account ${record.account}, and this source is account ${ACCOUNT}: no wallet it creates there could send anything`)
  if (record.envelope !== ENVELOPE) blockers.push(`${active} runs transaction rules ${record.envelope ?? "that its record does not name"}, and this source signs for ${ENVELOPE}: the network would refuse every payment`)
  if (active === "local" || /^https?:\/\/(localhost|127\.|\[::1\])/.test(record.rpc)) blockers.push(`${active} is a network on one developer's machine (${record.rpc})`)
  return { active, errors, blockers }
}

function main() {
  const root = resolve(import.meta.dirname, "../..")
  const read = (path) => (existsSync(join(root, path)) ? JSON.parse(readFileSync(join(root, path), "utf8")) : null)
  const production = process.argv.includes("--production") || process.env.VERCEL_ENV === "production"
  const { active, errors, blockers } = checkRelease(read)
  const list = (lines) => lines.map((l) => `  - ${l}`).join("\n")

  if (errors.length || (production && blockers.length)) {
    console.error(`${production ? "PRODUCTION BUILD" : "BUILD"} REFUSED on ${active}:\n${list([...errors, ...(production ? blockers : [])])}`)
    if (production) console.error("The deployment that is serving now stays in place. See docs/runbook.md, Switch the network.")
    process.exit(1)
  }
  if (blockers.length) {
    const rule = "=".repeat(100)
    console.warn(`${rule}\nWARNING: NOT FOR PRODUCTION. This build is for looking at only; a production build of it is refused:\n${list(blockers)}\n${rule}`)
  } else console.log(`release check: ${active} runs account ${ACCOUNT} and its deployment matches`)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
