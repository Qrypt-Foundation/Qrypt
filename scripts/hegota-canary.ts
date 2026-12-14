// Fresh, throwaway devnet wallet only. Default operation is read-only with respect to Ethereum.
// Persist two independent test seeds outside Git. Neither is a production wallet.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { formatEther, keccak256, toHex, type Hex } from "viem";
import { rpc } from "@qpay/frametx";
import { hegota as net } from "../packages/protocol/src/hegota-network.ts";
import { checkNetwork } from "../packages/protocol/src/profiles.ts";
import { build, identity } from "../packages/protocol/src/hegota-account/index.ts";
import { encodeHegota, hegotaHashes } from "../packages/protocol/src/hegota.ts";
import { LeanSphincs, signHegota, verifyHegota } from "../packages/lean/hegota/protocol.ts";
import { allowed } from "../app/api/hegota.ts";

const read = <T = Hex>(method: string, ...params: unknown[]) => rpc<T>(net.rpc, method, params);
type Header = { number: Hex; hash: Hex; timestamp: Hex; baseFeePerGas: Hex };
const block = (tag: string) => read<Header>("eth_getBlockByNumber", tag, false);
const [chain, origin, tip] = await Promise.all([read("eth_chainId"), block("0x0"), block("latest")]);
checkNetwork(net, chain, origin.hash);
assert(Math.abs(Date.now() / 1000 - Number(tip.timestamp)) < 120);
assert.equal(keccak256(await read("eth_getCode", net.deployer, tip.number)), net.deployerHash);
const dir = ".qpay/hegota-0-canary-v1";
mkdirSync(dir, { recursive: true, mode: 0o700 });
function wallet(name: string) {
  const path = join(dir, name);
  if (!existsSync(path)) writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600 });
  assert.equal(statSync(path).mode & 0o077, 0);
  const signer = new LeanSphincs(readFileSync(path));
  const pk = toHex(signer.publicKey);
  return { signer, pk, ...identity(pk) };
}
const sender = wallet("sender"),
  to = wallet("recipient").address;
const id = join(dir, "identity.json");
const addresses = JSON.stringify({ from: sender.address, to });
if (!existsSync(id)) writeFileSync(id, addresses, { flag: "wx", mode: 0o600 });
assert.equal(readFileSync(id, "utf8"), addresses, "Account template changed");
const get = (method: string) => read(method, sender.address, tip.number);
const [code, funds, nonce] = await Promise.all([
  get("eth_getCode"),
  get("eth_getBalance"),
  get("eth_getTransactionCount"),
]);
const active = code !== "0x";
assert(!active || code.toLowerCase() === sender.runtime.toLowerCase());
assert.equal(active, BigInt(nonce) > 0n);
console.log(
  "Hegotá devnet-0",
  sender.address,
  formatEther(BigInt(funds)),
  "test ETH",
  "nonce",
  Number(nonce),
  "active",
  active,
);
const value = 1000000000000n;
const tx = build({
  pk: sender.pk,
  chainId: net.chainId,
  nonce: BigInt(nonce),
  active,
  to,
  value,
  priorityFeePerGas: 1000000000n,
  maxFeePerGas: BigInt(tip.baseFeePerGas) * 2n + 2000000000n,
});
console.log("Maximum test ETH required", formatEther(value + tx.maxFee));
async function submit(record: string, label: string) {
  assert(BigInt(funds) >= value + tx.maxFee && tx.maxFee <= 10n ** 17n);
  const signed = signHegota(tx, sender.signer);
  assert.deepEqual(verifyHegota(signed), [true]);
  const raw = encodeHegota(signed);
  assert(allowed("eth_sendRawTransaction", [raw]));
  const { txHash } = hegotaHashes(signed);
  writeFileSync(join(dir, record), JSON.stringify({ txHash, to }), { flag: "wx", mode: 0o600 });
  console.log(label, txHash, "to", to);
  assert.equal(await read("eth_sendRawTransaction", raw), txHash);
}
if (process.argv.includes("--first-payment")) {
  assert(!active && BigInt(nonce) === 0n);
  await submit("submitted.json", "First payment");
}
if (process.argv.includes("--repeat")) {
  assert(active && BigInt(nonce) >= 2n && !existsSync(join(dir, "repeat.json")));
  await submit("repeat.json", "Repeat payment");
}
async function check(file: string, frames: number, label: string) {
  const record = join(dir, file);
  if (!existsSync(record)) return;
  const { txHash } = JSON.parse(readFileSync(record, "utf8"));
  const receipt = await read<{
    transactionHash: Hex;
    blockHash: Hex;
    blockNumber: Hex;
    status: Hex;
    payer: Hex;
    frameReceipts: { status: Hex }[];
  } | null>("eth_getTransactionReceipt", txHash);
  if (!receipt) return console.log("No receipt yet", txHash);
  assert.equal(receipt.transactionHash, txHash);
  assert.equal((await block(receipt.blockNumber)).hash, receipt.blockHash);
  assert.equal(receipt.payer.toLowerCase(), sender.address.toLowerCase());
  assert.equal(Number(receipt.status), 1);
  assert.equal(receipt.frameReceipts.length, frames);
  assert(receipt.frameReceipts.every((f) => Number(f.status) === 1));
  assert.equal(
    (await read("eth_getCode", sender.address, receipt.blockNumber)).toLowerCase(),
    sender.runtime.toLowerCase(),
  );
  assert.equal(
    BigInt(await read("eth_getBalance", to, receipt.blockNumber)) -
      BigInt(await read("eth_getBalance", to, toHex(BigInt(receipt.blockNumber) - 1n))),
    value,
  );
  console.log("PASS", label, txHash, "block", Number(receipt.blockNumber));
}
await check("submitted.json", 4, "self-paid deployment and recipient delta");
await check("repeat.json", 3, "repeat payment from the deployed account and recipient delta");
