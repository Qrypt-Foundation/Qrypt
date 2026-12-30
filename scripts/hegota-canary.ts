// Fresh, throwaway devnet account v3 on the network in networks.json. Without a flag it is read-only: it reports the
// account and checks any recorded payment. `--deploy` deploys the account from the devnet deployer EOA (account v3 has
// no deploy frame), `--pay` sends one self-paid 0.000001 test ETH payment to a second throwaway account, `--repeat`
// one more. The seeds live outside Git under .qpay/ and are never production keys. Nothing prints a key.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { formatEther, keccak256, toHex, type Hex } from "viem";
import { CREATE2_DEPLOYER, deployCalldataV3, paymentCall } from "../packages/protocol/src/hegota-account/index.ts";
import { network } from "../packages/protocol/src/networks.ts";
import { allowed } from "../app/api/hegota.ts";
import { block, checkLive, eoa, net, read, waitReceipt, walletOf } from "./lib/hegota-live.ts";
import { accountOf, assertIncluded, leanAccount, receiptOf, sendV3 } from "./lib/hegota-v3.ts";

const tip = await checkLive();
assert.equal(keccak256(await read("eth_getCode", net.deployer, tip.number)), net.deployerHash);
const dir = `.qpay/hegota-${network.name}-canary-v3`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
function account(name: string) {
  const path = join(dir, name);
  if (!existsSync(path)) writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600 });
  assert.equal(statSync(path).mode & 0o077, 0);
  return leanAccount(readFileSync(path));
}
const sender = account("sender");
const to = account("recipient").address;
const id = join(dir, "identity.json");
const addresses = JSON.stringify({ from: sender.address, to });
if (!existsSync(id)) writeFileSync(id, addresses, { flag: "wx", mode: 0o600 });
assert.equal(readFileSync(id, "utf8"), addresses, "Account template changed");

let state = await accountOf(read, sender.address);
console.log(net.label, sender.address, formatEther(state.eth), "test ETH", "nonce", Number(state.nonce), "deployed", state.deployed);
assert(!state.deployed || state.key === sender.pk, "the canary account holds another key");

if (process.argv.includes("--deploy") && !state.deployed) {
  const hash = await walletOf(eoa("deployer").key).sendTransaction({ to: CREATE2_DEPLOYER, data: deployCalldataV3(sender.pk), gas: 1_200_000n });
  const r = await waitReceipt(hash);
  assert.equal(r.status, "0x1", "deployment reverted");
  state = await accountOf(read, sender.address);
  assert(state.deployed && state.key === sender.pk);
  console.log("Deployed", sender.address, "in block", Number(r.blockNumber));
}

const value = 1_000_000_000_000n;
async function pay(record: string, label: string) {
  assert(state.deployed, "deploy the canary first: --deploy");
  assert(state.eth > value, `fund ${sender.address} with test ETH from the faucet first`);
  const sent = await sendV3({
    read: async (method, ...params) => {
      if (method === "eth_sendRawTransaction") assert(allowed(method, params), "the relay would forward this transaction");
      return read(method, ...params);
    },
    signer: sender.signer,
    account: sender.address,
    calls: [paymentCall(to, value)],
    payer: "self",
  });
  writeFileSync(join(dir, record), JSON.stringify({ txHash: sent.hash, to, frames: sent.tx.frames.length }), { flag: "wx", mode: 0o600 });
  console.log(label, sent.hash, "to", to);
}
if (process.argv.includes("--pay")) {
  assert(!existsSync(join(dir, "submitted.json")));
  await pay("submitted.json", "First payment");
}
if (process.argv.includes("--repeat")) {
  assert(!existsSync(join(dir, "repeat.json")));
  await pay("repeat.json", "Repeat payment");
}

async function check(file: string, label: string) {
  const record = join(dir, file);
  if (!existsSync(record)) return;
  const { txHash, frames } = JSON.parse(readFileSync(record, "utf8")) as { txHash: Hex; frames: number };
  const receipt = await receiptOf(read, txHash, 60_000).catch(() => null);
  if (!receipt) return console.log("No receipt yet", txHash);
  assert.equal(receipt.transactionHash.toLowerCase(), txHash);
  assert.equal((await block(receipt.blockNumber)).hash, receipt.blockHash);
  assert.equal(receipt.payer?.toLowerCase(), sender.address);
  assertIncluded(receipt, frames);
  const before = BigInt(await read("eth_getBalance", to, toHex(BigInt(receipt.blockNumber) - 1n)));
  const after = BigInt(await read("eth_getBalance", to, receipt.blockNumber));
  assert.equal(after - before, value);
  console.log("PASS", label, txHash, "block", Number(receipt.blockNumber), "gas", Number(receipt.gasUsed));
}
await check("submitted.json", "self-paid payment and recipient delta");
await check("repeat.json", "repeat payment and recipient delta");
