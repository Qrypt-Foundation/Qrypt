// Makes one Hegotá network the active one for the app, API, extension and scripts: checks it against its live RPC, fills
// a record's chain id and genesis hash the first time they can be read, flips `active` in networks.json and mirrors the
// network's deployment file to deployments/current.json.
//   pnpm set-network devnet-0
//   pnpm set-network devnet-1                       fills chainId and genesisHash, if the RPC serves the network its operators published
//   pnpm set-network devnet-1 --check               validate only, write nothing
//   pnpm set-network devnet-1 --rpc https://...     also replaces the record's RPC
//   pnpm set-network devnet-1 --refill              a relaunched devnet: overwrite chainId and genesisHash from the RPC
//   pnpm set-network devnet-1 --chain-id N          the chain id to expect, when the operators changed the announced one
//   pnpm set-network devnet-1 --genesis 0x...       the genesis hash to expect, when the published config cannot be read
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { isHash, keccak256, type Hex } from "viem";
import { CREATE2_DEPLOYER, CREATE2_DEPLOYER_CODE_HASH } from "../packages/protocol/src/create2.ts";
import type { StoredNetwork } from "../packages/protocol/src/networks.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FILE = resolve(ROOT, "packages/protocol/src/networks.json");
const CURRENT = resolve(ROOT, "deployments/current.json");

const file = JSON.parse(readFileSync(FILE, "utf8")) as { active: string; networks: Record<string, StoredNetwork> };
const usage = `usage: pnpm set-network <${Object.keys(file.networks).join("|")}> [--check] [--refill] [--rpc URL] [--chain-id N] [--genesis HASH]`;

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { check: { type: "boolean" }, refill: { type: "boolean" }, rpc: { type: "string" }, "chain-id": { type: "string" }, genesis: { type: "string" } },
  });
  const [name, ...extra] = positionals;
  if (!name || extra.length) throw Error("give exactly one network");
  if (!Object.hasOwn(file.networks, name)) throw Error(`there is no network "${name}" in networks.json`);
  if (values.rpc !== undefined && !/^https?:$/.test(URL.parse(values.rpc)?.protocol ?? "")) throw Error(`--rpc "${values.rpc}" is not an http(s) URL`);
  if (values.genesis !== undefined && !isHash(values.genesis)) throw Error(`--genesis "${values.genesis}" is not a 32-byte hash`);
  const chainId = values["chain-id"];
  if (chainId !== undefined && !/^[1-9]\d*$/.test(chainId)) throw Error(`--chain-id "${chainId}" is not a chain id`);
  return { name, ...values, chainId: chainId === undefined ? undefined : Number(chainId), genesis: values.genesis?.toLowerCase() };
}

interface Identity {
  chainId: number;
  genesisHash: string;
}
const same = (a: { chainId: number | null; genesisHash: string | null }, b: Identity) =>
  a.chainId === b.chainId && a.genesisHash?.toLowerCase() === b.genesisHash;
const say = (n: { chainId: number | null; genesisHash: string | null }) => `chain ${n.chainId} genesis ${n.genesisHash}`;

async function fetchText(url: string, init?: RequestInit): Promise<string> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }).catch((e: Error) => {
    throw Error(`${url} did not answer (${(e.cause as Error | undefined)?.message || e.message})`);
  });
  if (!res.ok) throw Error(`${url} answered HTTP ${res.status}`);
  return res.text();
}

async function readChain(url: string) {
  const rpc = async <T>(method: string, params: unknown[]): Promise<T> => {
    const text = await fetchText(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    let body: { result?: T | null; error?: { message: string } };
    try {
      body = JSON.parse(text);
    } catch {
      throw Error(`${url} did not answer ${method} with JSON. Is it a JSON-RPC endpoint?`);
    }
    if (body.error) throw Error(`${url} refused ${method}: ${body.error.message}`);
    if (body.result == null) throw Error(`${url} has no answer to ${method} ${JSON.stringify(params)}. It may still be syncing.`);
    return body.result;
  };
  const [chainId, genesis, tip, deployerCode] = await Promise.all([
    rpc<Hex>("eth_chainId", []),
    rpc<{ hash: Hex }>("eth_getBlockByNumber", ["0x0", false]),
    rpc<{ number: Hex; timestamp: Hex }>("eth_getBlockByNumber", ["latest", false]),
    rpc<Hex>("eth_getCode", [CREATE2_DEPLOYER, "latest"]),
  ]);
  return { chainId: Number(BigInt(chainId)), genesisHash: genesis.hash.toLowerCase(), tip, deployerCode };
}

/** The network's identity as its operators published it. */
async function readPublished(base: string): Promise<Identity> {
  const [genesis, hash] = await Promise.all([fetchText(`${base}/genesis.json`), fetchText(`${base}/deposit_contract_block_hash.txt`)]);
  return { chainId: (JSON.parse(genesis) as { config: { chainId: number } }).config.chainId, genesisHash: hash.trim().toLowerCase() };
}

/** An RPC may name a record for the first time, or again after a relaunch, only if it serves the network the record is for. */
async function checkIdentity(name: string, record: StoredNetwork, live: Identity, expected?: string) {
  const other = Object.entries(file.networks).find(([n, r]) => n !== name && same(r, live));
  if (other) throw Error(`${record.rpc} serves ${other[0]} (${say(live)}), not ${name}`);
  if (expected) {
    if (expected !== live.genesisHash) throw Error(`${record.rpc} has genesis ${live.genesisHash}, not the expected ${expected}`);
    return;
  }
  if (!record.published) return;
  const published = await readPublished(record.published).catch((e: Error) => {
    throw Error(`cannot check that ${record.rpc} serves ${name}: ${e.message}. Get the genesis hash from its operators and pass --genesis.`);
  });
  if (!same(published, live)) throw Error(`${record.rpc} serves ${say(live)}, but ${name} was published as ${say(published)} (${record.published})`);
}

async function main() {
  const { name, check, refill, rpc, chainId, genesis } = options();
  const record = { ...file.networks[name], ...(rpc && { rpc }) };
  const live = await readChain(record.rpc);

  if (chainId !== undefined && chainId !== live.chainId) throw Error(`${record.rpc} serves chain ${live.chainId}, not the expected ${chainId}`);
  const planned = record.chainId === null && chainId === undefined ? record.plannedChainId : undefined;
  if (planned !== undefined && planned !== live.chainId)
    throw Error(`${record.rpc} serves chain ${live.chainId}, but ${name} was announced as chain ${planned}. If its operators changed that, pass --chain-id ${live.chainId}.`);

  const fill = !same(record, live);
  if (fill) {
    if (!refill && (record.chainId !== null || record.genesisHash !== null))
      throw Error(`${record.rpc} serves ${say(live)}, but the record of ${name} is ${say(record)}. If the network was relaunched, pass --refill.`);
    await checkIdentity(name, record, live, genesis);
  } else if (genesis && genesis !== live.genesisHash) throw Error(`${name} has genesis ${live.genesisHash}, not the expected ${genesis}`);
  record.chainId = live.chainId;
  record.genesisHash = live.genesisHash as Hex;

  const age = Math.round(Date.now() / 1000 - Number(live.tip.timestamp));
  console.log(`${name}: ${say(live)} head ${Number(live.tip.number)} (${age} s old)`);
  if (age > 120) console.warn("warning: the head is more than two minutes old, the network may be stalled");
  if (record.account !== "v3") console.warn(`warning: ${name} runs account ${record.account}. Nothing this source signs is valid there, and its production build is refused.`);
  const deployer = live.deployerCode !== "0x" && keccak256(live.deployerCode) === CREATE2_DEPLOYER_CODE_HASH;
  console.log(deployer ? `CREATE2 deployer present at ${CREATE2_DEPLOYER}` : `warning: no Arachnid CREATE2 deployer at ${CREATE2_DEPLOYER}; pnpm deploy:hegota will report what to do`);

  // A relaunch can keep the chain ID, so only the genesis hash tells whether these contracts still exist.
  const path = resolve(ROOT, record.deploymentFile);
  const text = existsSync(path) ? readFileSync(path, "utf8") : null;
  const deployment = text && (JSON.parse(text) as Identity);
  const deployed = deployment && same(deployment, live);
  const note = deployed
    ? `deployments/current.json <- ${record.deploymentFile}`
    : `${deployment ? `${record.deploymentFile} is for ${say(deployment)}, which is gone` : `${record.deploymentFile} does not exist`}. ` +
      `The app will not build until you run: pnpm deploy:hegota (it writes that file and deployments/current.json)`;

  if (check) return console.log(`${note}\ncheck only: ${name} ${fill ? "would be filled in" : "matches its record"}, nothing written`);
  file.networks[name] = record;
  file.active = name;
  writeFileSync(FILE, JSON.stringify(file, null, 2) + "\n");
  if (deployed) writeFileSync(CURRENT, text!);
  console.log(`${note}\nactive network: ${name}${fill ? " (record filled from the RPC)" : ""}`);
}

main().catch((e: Error & { code?: string }) => {
  console.error(`set-network: ${e.message}`);
  if (e.code?.startsWith("ERR_PARSE_ARGS") || /^(give exactly|there is no network|--)/.test(e.message)) console.error(usage);
  process.exit(1);
});
