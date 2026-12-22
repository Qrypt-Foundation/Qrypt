import assert from "node:assert/strict"
import { test } from "node:test"
import { ACCOUNT, checkRelease } from "./check-release.mjs"

const NETWORKS = "packages/protocol/src/networks.json"
const record = { chainId: 7, genesisHash: "0xaa", rpc: "https://rpc.example", account: ACCOUNT, deploymentFile: "deployments/x.json" }
const deployment = { chainId: 7, genesisHash: "0xaa", usdc: "0x01" }

/** A repository that may ship, with `over` replacing whole files and `net` fields of the active record. */
function run({ net = {}, active = "x", ...over } = {}) {
  const files = {
    [NETWORKS]: { active, networks: { x: { ...record, ...net }, local: { ...record, rpc: "http://localhost:8545" } } },
    "deployments/x.json": deployment,
    "deployments/current.json": { ...deployment },
    ...over,
  }
  const { errors, blockers } = checkRelease((path) => files[path] ?? null)
  return { errors: errors.join("\n"), blockers: blockers.join("\n") }
}

test("a network that runs this account and has a matching deployment may ship", () => assert.deepEqual(run(), { errors: "", blockers: "" }))

test("a network on another account version blocks production only", () => {
  const r = run({ net: { account: "v2" } })
  assert.equal(r.errors, "")
  assert.match(r.blockers, /runs account v2/)
})
test("a record without `account` blocks production", () => assert.match(run({ net: { account: undefined } }).blockers, /account undefined/))
test("the local network blocks production", () => assert.match(run({ active: "local" }).blockers, /developer's machine/))

test("an unfilled record fails every build", () => {
  assert.match(run({ net: { chainId: null } }).errors, /no chain ID/)
  assert.match(run({ net: { genesisHash: null } }).errors, /no genesis hash/)
})
test("an unknown active network fails every build", () => assert.match(run({ active: "gone" }).errors, /no record/))
test("a missing deployment fails every build", () => assert.match(run({ "deployments/x.json": undefined }).errors, /does not exist/))
test("another network's current.json fails every build", () =>
  assert.match(run({ "deployments/current.json": { ...deployment, chainId: 8 } }).errors, /not a copy/))
test("a deployment from before a relaunch fails every build", () => {
  const old = { ...deployment, genesisHash: "0xbb" }
  assert.match(run({ "deployments/x.json": old, "deployments/current.json": old }).errors, /genesis 0xbb/)
})
