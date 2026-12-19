// Makes one Hegotá network the active one for the app, API, extension and scripts: checks it against its live RPC, fills
// a record's chain id and genesis hash the first time they can be read, flips `active` in networks.json and mirrors the
// network's deployment file to deployments/current.json.
//   pnpm set-network devnet-0
//   pnpm set-network devnet-1                       fills chainId and genesisHash from the RPC
//   pnpm set-network devnet-1 --rpc https://...     also replaces the record's RPC (the record is then written)
//   pnpm set-network devnet-1 --check               validate only, write nothing
//   pnpm set-network devnet-1 --refill              a relaunched devnet: overwrite chainId and genesisHash from the RPC
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { keccak256, type Hex } from "viem";
import { CREATE2_DEPLOYER_ADDRESS, CREATE2_DEPLOYER_CODE_HASH, type NetworkName, type StoredNetwork } from "../packages/protocol/src/networks.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FILE = resolve(ROOT, "packages/protocol/src/networks.json");
const CURRENT = resolve(ROOT, "deployments/current.json");

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => args[args.indexOf(`--${name}`) + 1];
const file = JSON.parse(readFileSync(FILE, "utf8")) as { active: NetworkName; networks: Record<NetworkName, StoredNetwork> };
const names = Object.keys(file.networks) as NetworkName[];
const name = args.find((a) => !a.startsWith("--") && names.includes(a as NetworkName)) as NetworkName | undefined;
if (!name) {
  console.error(`usage: pnpm set-network <${names.join("|")}> [--rpc URL] [--check] [--refill]`);
  process.exit(1);
}

const record = { ...file.networks[name] };
if (flag("rpc")) record.rpc = option("rpc");

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(record.rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const [chainHex, genesis, tip, deployerCode] = await Promise.all([
  rpc<Hex>("eth_chainId", []),
  rpc<{ hash: Hex }>("eth_getBlockByNumber", ["0x0", false]),
  rpc<{ number: Hex; timestamp: Hex }>("eth_getBlockByNumber", ["latest", false]),
  rpc<Hex>("eth_getCode", [CREATE2_DEPLOYER_ADDRESS, "latest"]),
]).catch((e: Error) => fail(`${name}: cannot read ${record.rpc}: ${e.message}`));

const chainId = Number(BigInt(chainHex));
const genesisHash = genesis.hash.toLowerCase() as Hex;
const refill = flag("refill");
if (record.chainId !== null && record.chainId !== chainId && !refill)
  fail(`${name}: the RPC reports chain ${chainId}, the record says ${record.chainId}. Pass --refill if the network was relaunched.`);
if (record.genesisHash !== null && record.genesisHash.toLowerCase() !== genesisHash && !refill)
  fail(`${name}: the RPC's genesis is ${genesisHash}, the record says ${record.genesisHash}. Pass --refill if the network was relaunched.`);
const filled = record.chainId !== chainId || record.genesisHash?.toLowerCase() !== genesisHash;
record.chainId = chainId;
record.genesisHash = genesisHash;

const age = Date.now() / 1000 - Number(BigInt(tip.timestamp));
console.log(`${name}: chain ${chainId} genesis ${genesisHash} head ${Number(BigInt(tip.number))} (${Math.round(age)} s old)`);
if (age > 120) console.warn("warning: the head is more than two minutes old, the network may be stalled");
const deployerOk = deployerCode !== "0x" && keccak256(deployerCode) === CREATE2_DEPLOYER_CODE_HASH;
console.log(deployerOk ? `CREATE2 deployer present at ${CREATE2_DEPLOYER_ADDRESS}` : `warning: no Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER_ADDRESS}; scripts/deploy-hegota.ts will report what to do`);

const deploymentFile = resolve(ROOT, record.deploymentFile);
const deployed = existsSync(deploymentFile) ? (JSON.parse(readFileSync(deploymentFile, "utf8")) as { chainId: number }) : null;
if (deployed && deployed.chainId !== chainId) fail(`${record.deploymentFile} is for chain ${deployed.chainId}, not ${chainId}. Delete it or redeploy.`);

if (flag("check")) {
  console.log(`check only: ${name} ${filled ? "would be filled in" : "matches its record"}, nothing written`);
  process.exit(0);
}

file.networks[name] = record;
file.active = name;
writeFileSync(FILE, JSON.stringify(file, null, 2) + "\n");
if (deployed) {
  copyFileSync(deploymentFile, CURRENT);
  console.log(`deployments/current.json <- ${record.deploymentFile}`);
} else {
  console.warn(
    `warning: ${record.deploymentFile} does not exist yet, so deployments/current.json still describes another chain and anything that imports it will refuse to start.\n` +
      "Run: npx tsx scripts/deploy-hegota.ts (it writes both files).",
  );
}
console.log(`active network: ${name}${filled ? " (record filled from the RPC)" : ""}`);
