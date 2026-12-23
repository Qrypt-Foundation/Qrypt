// Writes the running local network's chain id and genesis hash into the `local` record of networks.json. The genesis
// hash changes with every launch (the genesis time does), and `pnpm set-network` refuses a record that disagrees with its
// RPC unless it is run with --refill, which also flips `active`. This changes only the `local` record.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const FILE = resolve(import.meta.dirname, "../../packages/protocol/src/networks.json");
const file = JSON.parse(readFileSync(FILE, "utf8"));
const record = file.networks.local;
if (!record) throw Error("networks.json has no `local` record");
const rpc = async (method: string, ...params: unknown[]) => {
  const res = await fetch(record.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return (await res.json()).result;
};
const chainId = Number(BigInt(await rpc("eth_chainId")));
const genesisHash = (await rpc("eth_getBlockByNumber", "0x0", false)).hash.toLowerCase();
if (record.chainId !== chainId || record.genesisHash !== genesisHash) {
  Object.assign(record, { chainId, genesisHash });
  writeFileSync(FILE, JSON.stringify(file, null, 2) + "\n");
  console.log(`networks.json local: chain ${chainId} genesis ${genesisHash} (updated)`);
} else console.log(`networks.json local: chain ${chainId} genesis ${genesisHash} (unchanged)`);
