// Live Hegotá helpers for scripts, on the network named in packages/protocol/src/networks.json: reads and the devnet
// EOAs under .qpay/.
// Every key here is a disposable devnet key. Nothing prints a key.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createWalletClient, defineChain, http, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { rpc } from "@qpay/frametx";
import { hegota as net } from "../../packages/protocol/src/hegota-network.ts";
import { networkLabel } from "../../packages/protocol/src/networks.ts";
import { checkNetwork } from "../../packages/protocol/src/profiles.ts";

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

export type FrameReceipt = { status: Hex; outcome?: string; gasUsed: Hex; logs: unknown[] };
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
    // Besu leaves the frames out of a frame transaction's receipt, and the public RPC asks it now and then.
    if (r && ((r as { type?: Hex }).type !== "0x6" || r.frameReceipts)) return r;
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw Error("No receipt within " + timeoutMs / 1000 + " s for " + hash);
}

/** Where the devnet keys live. QRYPT_QPAY points a worktree at the main checkout's keys. */
const QPAY = process.env.QRYPT_QPAY ?? ".qpay";

const keyPaths = new Map<string, string>();
/** Reads the EOA `name` from `path` instead of .qpay/hegota-<name>.key (a fresh network wants a fresh deployer key). */
export const useKeyFile = (name: string, path: string) => void keyPaths.set(name, path);

/** A devnet secp256k1 key under .qpay/hegota-<name>.key (or the path given to `useKeyFile`), created on first use. */
export function eoa(name: string) {
  mkdirSync(QPAY, { recursive: true, mode: 0o700 });
  const path = keyPaths.get(name) ?? join(QPAY, `hegota-${name}.key`);
  if (!existsSync(path)) {
    writeFileSync(path, generatePrivateKey(), { flag: "wx", mode: 0o600 });
    console.log(`created a new ${name} key: ${path}`);
  }
  assert.equal(statSync(path).mode & 0o077, 0, path + " is readable by others");
  const key = readFileSync(path, "utf8").trim() as Hex;
  return { key, account: privateKeyToAccount(key) };
}

export const chain = defineChain({
  id: Number(net.chainId),
  name: networkLabel,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [net.rpc] } },
});

export const walletOf = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(net.rpc) });
