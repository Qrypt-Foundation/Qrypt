// Live Hegotá devnet-0 helpers for scripts: reads, the canary lean account and devnet EOAs under .qpay/.
// Every key here is a disposable devnet key. Nothing prints a key.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createWalletClient, defineChain, http, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { rpc } from "@qpay/frametx";
import { hegota as net } from "../../packages/protocol/src/hegota-network.ts";
import { checkNetwork, hegotaFixture } from "../../packages/protocol/src/profiles.ts";
import { identity, maxGas } from "../../packages/protocol/src/hegota-account/index.ts";
import { encodeHegota, hegotaHashes, type HegotaTx, type ProofFrame } from "../../packages/protocol/src/hegota.ts";
import { LeanSphincs, placeholderFrame, signHegota } from "../../packages/lean/hegota/protocol.ts";

export { net };
export const read = <T = Hex>(method: string, ...params: unknown[]) => rpc<T>(net.rpc, method, params);
export type Header = { number: Hex; hash: Hex; timestamp: Hex; baseFeePerGas: Hex };
export const block = (tag: string) => read<Header>("eth_getBlockByNumber", tag, false);

export async function checkLive() {
  const [chain, origin, tip] = await Promise.all([read("eth_chainId"), block("0x0"), block("latest")]);
  checkNetwork(net, chain, origin.hash);
  assert(Math.abs(Date.now() / 1000 - Number(tip.timestamp)) < 120, "Hegotá head is stale");
  return tip;
}

export type FrameReceipt = { status: Hex; gasUsed: Hex; logs: unknown[] };
export type Receipt = {
  transactionHash: Hex;
  blockNumber: Hex;
  blockHash: Hex;
  status: Hex;
  gasUsed: Hex;
  payer?: Address;
  contractAddress?: Address | null;
  frameReceipts?: FrameReceipt[];
  logs: { address: Address; topics: Hex[]; data: Hex }[];
};

export async function waitReceipt(hash: Hex, timeoutMs = 180_000): Promise<Receipt> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await read<Receipt | null>("eth_getTransactionReceipt", hash);
    if (r) return r;
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw Error("No receipt within " + timeoutMs / 1000 + " s for " + hash);
}

const QPAY = ".qpay";

/** A devnet secp256k1 key under .qpay/hegota-<name>.key, created on first use. */
export function eoa(name: string) {
  mkdirSync(QPAY, { recursive: true, mode: 0o700 });
  const path = join(QPAY, `hegota-${name}.key`);
  if (!existsSync(path)) writeFileSync(path, generatePrivateKey(), { flag: "wx", mode: 0o600 });
  assert.equal(statSync(path).mode & 0o077, 0, path + " is readable by others");
  const key = readFileSync(path, "utf8").trim() as Hex;
  return { key, account: privateKeyToAccount(key) };
}

export const chain = defineChain({
  id: Number(net.chainId),
  name: "Hegotá devnet-0",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [net.rpc] } },
});

export const walletOf = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(net.rpc) });

/** The canary lean account (old 79-byte template): approves both scopes in its VERIFY frame, so any SENDER frames run. */
export function canary() {
  const signer = new LeanSphincs(readFileSync(".qpay/hegota-0-canary-v1/sender"));
  const pk = toHex(signer.publicKey);
  return { signer, pk, ...identity(pk) };
}

/** Sign and send `frames` (SENDER/DEFAULT) from the canary, after its proof and VERIFY frames. Waits for the receipt. */
export async function canarySend(frames: ProofFrame[], tipGwei = 1n): Promise<Receipt> {
  const tip = await checkLive();
  const c = canary();
  const nonce = BigInt(await read("eth_getTransactionCount", c.address, "latest"));
  assert((await read("eth_getCode", c.address, "latest")) !== "0x", "canary account is not deployed");
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope,
    chainId: net.chainId,
    nonce,
    sender: c.address.toLowerCase() as Address,
    frames: [
      placeholderFrame(c.signer),
      { mode: 1, flags: 3, target: null, execution: 5000n, state: 0n, value: 0n, data: "0x" },
      ...frames,
    ],
    maxFee: 0n,
    priorityFee: tipGwei * 10n ** 9n,
    blobs: [],
  };
  tx.maxFee = (BigInt(tip.baseFeePerGas) * 2n + tx.priorityFee) * maxGas(tx);
  const signed = signHegota(tx, c.signer);
  const { txHash } = hegotaHashes(signed);
  assert.equal(await read("eth_sendRawTransaction", encodeHegota(signed)), txHash);
  return waitReceipt(txHash);
}
