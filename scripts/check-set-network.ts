// `pnpm set-network` against stub networks, offline: the real script in a throwaway copy of the files it reads and writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { CREATE2_DEPLOYER_RUNTIME } from "../packages/protocol/src/create2.ts";

const ROOT = resolve(import.meta.dirname, "..");
const NETWORKS = "packages/protocol/src/networks.json";
const CURRENT = "deployments/current.json";
const hash = (digit: string) => "0x" + digit.repeat(64);
const [A, B] = [hash("a"), hash("b")];

let chain: { chainId: number; genesis: string | null; html?: boolean };
let published: { chainId: number; genesis: string } | null;
const server = createServer(async (req, res) => {
  if (req.method === "GET") {
    if (!published) return res.writeHead(404).end();
    return res.end(req.url!.endsWith("genesis.json") ? JSON.stringify({ config: { chainId: published.chainId } }) : published.genesis + "\n");
  }
  if (chain.html) return res.end("<html>");
  let text = "";
  for await (const part of req) text += part;
  const { method, params } = JSON.parse(text);
  const block = params[0] === "0x0" ? chain.genesis && { hash: chain.genesis } : { number: "0x10", timestamp: "0x" + Math.floor(Date.now() / 1000).toString(16) };
  const result = { eth_chainId: "0x" + chain.chainId.toString(16), eth_getCode: CREATE2_DEPLOYER_RUNTIME, eth_getBlockByNumber: block }[method as string];
  res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
});

let dir: string;
let url: string;
const read = (path: string) => JSON.parse(readFileSync(join(dir, path), "utf8"));
const write = (path: string, value: unknown) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), JSON.stringify(value));
};
const run = (...args: string[]) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", join(dir, "scripts/set-network.ts"), ...args], { cwd: dir });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => done({ code, out }));
  });

before(() => new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done())));
after(() => server.close());
beforeEach((t) => {
  dir = mkdtempSync(join(tmpdir(), "qrypt-set-network-"));
  (t as { after(fn: () => void): void }).after?.(() => rmSync(dir, { recursive: true, force: true }));
  for (const f of ["scripts/set-network.ts", "packages/protocol/src/networks.ts", "packages/protocol/src/create2.ts"]) cpSync(join(ROOT, f), join(dir, f));
  symlinkSync(join(ROOT, "node_modules"), join(dir, "node_modules"));
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const record = { rpc: url, explorer: "", faucet: "", published: `${url}/new`, account: "v3" };
  write(NETWORKS, {
    active: "old",
    networks: {
      old: { ...record, chainId: 1, genesisHash: A, deploymentFile: "deployments/old.json" },
      new: { ...record, chainId: null, genesisHash: null, deploymentFile: "deployments/new.json" },
    },
  });
  write("deployments/old.json", { chainId: 1, genesisHash: A, startBlock: 9 });
  write(CURRENT, { chainId: 1, genesisHash: A, startBlock: 9 });
  chain = { chainId: 2, genesis: B };
  published = { chainId: 2, genesis: B };
});
/** Runs and expects a refusal that says `why` and leaves every file alone. */
async function refused(why: RegExp, ...args: string[]) {
  const before = [readFileSync(join(dir, NETWORKS), "utf8"), readFileSync(join(dir, CURRENT), "utf8")];
  const { code, out } = await run(...args);
  assert.equal(code, 1, out);
  assert.match(out, why);
  assert.doesNotMatch(out, /TypeError|\n\s+at /, "a stack trace reached the operator");
  assert.deepEqual([readFileSync(join(dir, NETWORKS), "utf8"), readFileSync(join(dir, CURRENT), "utf8")], before);
}

test("refuses an unknown flag, a missing value, an unknown network and no network", async () => {
  await refused(/--chek/, "new", "--chek");
  await refused(/--rpc/, "new", "--rpc");
  await refused(/not an http/, "new", "--rpc", "localhost");
  await refused(/no network "newer"/, "newer");
  await refused(/usage/);
  await refused(/exactly one/, "old", "new");
});
test("fills a new record from an RPC that serves the published network", async () => {
  const { code, out } = await run("new");
  assert.equal(code, 0, out);
  const { active, networks } = read(NETWORKS);
  assert.deepEqual([active, networks.new.chainId, networks.new.genesisHash, networks.new.account], ["new", 2, B, "v3"]);
  assert.match(out, /pnpm deploy:hegota/);
  assert.equal(read(CURRENT).chainId, 1, "no deployment yet, so nothing is mirrored");
});
test("--check writes nothing", async () => {
  const before = readFileSync(join(dir, NETWORKS), "utf8");
  const { code, out } = await run("new", "--check");
  assert.equal(code, 0, out);
  assert.match(out, /would be filled in/);
  assert.equal(readFileSync(join(dir, NETWORKS), "utf8"), before);
});
test("refuses to fill a record from another network", async () => {
  chain = { chainId: 1, genesis: A };
  await refused(/serves old/, "new");
  chain = { chainId: 3, genesis: hash("c") };
  await refused(/was published as chain 2/, "new");
});
test("needs --genesis when the published config cannot be read", async () => {
  published = null;
  await refused(/pass --genesis/, "new");
  await refused(/not the expected/, "new", "--genesis", A);
  assert.equal((await run("new", "--genesis", B)).code, 0);
});
test("needs --chain-id when the live chain is not the announced one", async () => {
  const file = read(NETWORKS);
  file.networks.new.plannedChainId = 3;
  write(NETWORKS, file);
  await refused(/announced as chain 3.*--chain-id 2/, "new");
  await refused(/not the expected 4/, "new", "--chain-id", "4");
  await refused(/not a chain id/, "new", "--chain-id", "two");
  const { code, out } = await run("new", "--chain-id", "2");
  assert.equal(code, 0, out);
  assert.equal((await run("new")).code, 0, "a filled record no longer needs the flag");
});
test("explains an RPC that has no genesis or does not speak JSON-RPC", async () => {
  chain.genesis = null;
  await refused(/eth_getBlockByNumber/, "new");
  chain.html = true;
  await refused(/Is it a JSON-RPC endpoint/, "new");
  await refused(/did not answer/, "new", "--rpc", "http://127.0.0.1:1");
});
test("a relaunch needs --refill, and leaves the old deployment out even when the chain ID is unchanged", async () => {
  chain = published = { chainId: 1, genesis: B };
  await refused(/pass --refill/, "old");
  const { code, out } = await run("old", "--refill");
  assert.equal(code, 0, out);
  assert.match(out, /which is gone/);
  assert.equal(read(NETWORKS).networks.old.genesisHash, B);
  assert.equal(read(CURRENT).genesisHash, A, "the stale deployment is not passed off as the new network's");
});
test("mirrors a deployment that belongs to the network", async () => {
  write(CURRENT, { chainId: 5, genesisHash: B });
  chain = { chainId: 1, genesis: A };
  assert.equal((await run("old")).code, 0);
  assert.deepEqual(read(CURRENT), read("deployments/old.json"));
});
