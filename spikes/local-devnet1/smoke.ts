// Sanity checks of the local Hegotá devnet-1 (spikes/local-devnet1/up.sh) with Qrypt's own codec and account v3.
//   npx tsx spikes/local-devnet1/smoke.ts [--rpc URL] [--deployer-key PATH] [--sponsor-key PATH] [--usdc ADDRESS] [--json]
//
// 1. eth_chainId, the head advancing, and the Arachnid CREATE2 deployer.
// 2. A throwaway leanSPHINCS key's v3 account: deploy it with a plain type-2 transaction from the deployer, fund it, and
//    send one self-paid frame transaction (kind "self"). The receipt's frameReceipts must all succeed.
// 3. The sponsored shape (kind "sponsor"): the sponsor EOA co-signs the 32-byte signature hash with secp256k1. Records
//    whether this client's mempool admits the pay frame, and whether it is then included.
// Key files default to .qpay/hegota-<role>.key (QPAY_DIR moves the directory). Reads no active network: the RPC and chain id come from the node. Keys are read from files and never printed.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  bytesToHex, createPublicClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, formatEther, http, parseAbi, parseEther, toHex, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, sign } from "viem/accounts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { encodeHegota, fillSecpProof, fullHash, sigHash, txHash, TX_HASH_IS_SIG_HASH as sigHashIsTxHash, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { signHegota, verifyHegota } from "../../packages/protocol/src/hegota-sign.ts";
import { CREATE2_DEPLOYER, decodeSigner, deployCalldataV3, identityV3, SIGNER_CALLDATA } from "../../packages/protocol/src/hegota-account/v3.ts";
import { buildV3, paymentCall, prefixExecution } from "../../packages/protocol/src/hegota-account/tx-v3.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const rpcUrl = option("rpc", "http://localhost:8545")!;
const keyFile = (role: string) => option(`${role}-key`, `${process.env.QPAY_DIR ?? ".qpay"}/hegota-${role}.key`)!;
const key = (role: string) => readFileSync(keyFile(role), "utf8").trim() as Hex;

const call = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
  const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
  if (body.error) throw Object.assign(Error(`${method}: ${body.error.message}`), { rpc: body.error });
  return body.result as T;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: Record<string, unknown> = {};
const note = (k: string, v: unknown) => {
  results[k] = v;
  console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))}`);
};

async function waitReceipt(hash: Hex, ms = 90_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await call<Record<string, unknown> | null>("eth_getTransactionReceipt", hash);
    if (r) return r;
    await sleep(1500);
  }
  throw Error(`no receipt for ${hash} within ${ms / 1000} s`);
}

// 1. The chain.
const chainId = BigInt(await call("eth_chainId"));
const genesis = await call<{ hash: Hex }>("eth_getBlockByNumber", "0x0", false);
const head0 = BigInt((await call<{ number: Hex }>("eth_getBlockByNumber", "latest", false)).number);
note("client", await call("web3_clientVersion"));
note("chainId", String(chainId));
note("genesisHash", genesis.hash);
let head1 = head0;
for (let i = 0; i < 40 && head1 <= head0; i++) {
  await sleep(1500);
  head1 = BigInt((await call<{ number: Hex }>("eth_getBlockByNumber", "latest", false)).number);
}
if (head1 <= head0) throw Error(`the head stayed at ${head0}`);
note("headAdvanced", `${head0} -> ${head1}`);
const create2Code = await call("eth_getCode", CREATE2_DEPLOYER, "latest");
if (create2Code === "0x") throw Error("no CREATE2 deployer in the genesis");
note("create2Deployer", `${CREATE2_DEPLOYER} (${(create2Code.length - 2) / 2} bytes)`);

const chain = defineChain({ id: Number(chainId), name: "local-devnet1", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } });
const pub = createPublicClient({ chain, transport: http(rpcUrl) });
const deployer = privateKeyToAccount(key("deployer"));
const wallet = createWalletClient({ account: deployer, chain, transport: http(rpcUrl) });
const sponsorKey = key("sponsor");
const sponsor = privateKeyToAccount(sponsorKey).address as Address;
note("deployerBalance", formatEther(await pub.getBalance({ address: deployer.address })));

// 2. A throwaway account: deploy through the CREATE2 deployer with a plain EIP-1559 transaction.
const seed = generatePrivateKey(); // 32 random bytes: the throwaway leanSPHINCS seed
const lean = new LeanSphincs(Uint8Array.from(Buffer.from(seed.slice(2), "hex")));
const publicKey = bytesToHex(lean.publicKey);
const { address: account, runtime } = identityV3(publicKey);
note("account", account);
const deployHash = await wallet.sendTransaction({ to: CREATE2_DEPLOYER, data: deployCalldataV3(publicKey), gas: 1_500_000n });
const deployReceipt = await pub.waitForTransactionReceipt({ hash: deployHash, timeout: 90_000 });
const code = await call("eth_getCode", account, "latest");
if (code.toLowerCase() !== runtime.toLowerCase()) throw Error(`deployed code differs from RUNTIME_V3 (${deployReceipt.status})`);
note("deployV3", { tx: deployHash, gasUsed: deployReceipt.gasUsed, status: deployReceipt.status });
const signer = decodeSigner(await call("eth_call", { to: account, data: SIGNER_CALLDATA }, "latest"));
if (signer.key !== publicKey) throw Error("signer() does not return the key");

const fundHash = await wallet.sendTransaction({ to: account, value: parseEther("1") });
await pub.waitForTransactionReceipt({ hash: fundHash, timeout: 90_000 });
note("funded", `${formatEther(await pub.getBalance({ address: account }))} ETH`);

const baseFee = BigInt((await call<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false)).baseFeePerGas);
const maxFeePerGas = baseFee * 2n + 10n ** 9n;
const recipient = privateKeyToAccount(generatePrivateKey()).address as Address;

/** Submits one signed transaction and reports the pool's answer, the receipt and every frame's status and gas. */
async function submit(label: string, tx: HegotaTx) {
  const raw = encodeHegota(tx);
  const hash = txHash(tx);
  note(`${label}.raw`, `${(raw.length - 2) / 2} bytes, ${tx.frames.length} frames, prefix execution ${prefixExecution(tx)}`);
  note(`${label}.leanProofsVerifyLocally`, JSON.stringify(verifyHegota(tx).filter((_, i) => tx.frames[i].target?.toLowerCase().endsWith("81a3"))));
  let sent: Hex;
  try {
    sent = await call("eth_sendRawTransaction", raw);
  } catch (e) {
    const rpc = (e as { rpc?: unknown }).rpc;
    note(`${label}.admitted`, "false");
    note(`${label}.rejection`, JSON.stringify(rpc ?? String(e)));
    return { admitted: false as const };
  }
  note(`${label}.admitted`, "true");
  note(`${label}.hash`, sent);
  if (sent.toLowerCase() !== hash.toLowerCase())
    note(
      `${label}.hashMismatch`,
      `node hash ${sent} = ${sent.toLowerCase() === fullHash(tx) ? "keccak256(raw tx), the pre-#12974 hash" : "neither the full-tx hash nor the signature hash"}; the codec's txHash is ${hash} (${sigHashIsTxHash ? "the 32-byte signature hash, #12974" : "the full-tx hash"})`,
    );
  let receipt: Record<string, any>;
  try {
    receipt = await waitReceipt(sent);
  } catch (e) {
    note(`${label}.included`, `false (${(e as Error).message})`);
    return { admitted: true as const, included: false as const };
  }
  const frames = (receipt.frameReceipts ?? []) as { status?: Hex | number; gasUsed?: Hex | string; [k: string]: unknown }[];
  note(`${label}.included`, `true in block ${BigInt(receipt.blockNumber)} (gasUsed ${BigInt(receipt.gasUsed)}, payer ${receipt.payer ?? "n/a"})`);
  note(`${label}.frames`, frames.map((f, i) => ({ i, mode: tx.frames[i]?.mode, status: f.status, gasUsed: f.gasUsed, outcome: f.outcome })));
  const failed = frames.map((f, i) => [i, f.status] as const).filter(([, s]) => BigInt(s ?? 0) !== 1n);
  note(`${label}.allFramesSucceeded`, String(frames.length === tx.frames.length && failed.length === 0));
  if (failed.length || frames.length !== tx.frames.length) note(`${label}.receipt`, JSON.stringify(receipt));
  return { admitted: true as const, included: true as const, receipt };
}

const fees = { maxFeePerGas };
const nonce = BigInt(await call("eth_getTransactionCount", account, "latest"));
const self = buildV3({ chainId, account, publicKey, nonce, fees, calls: [paymentCall(recipient, parseEther("0.01"))], payment: { kind: "self" } });
const selfTx = signHegota(self.tx, lean);
const selfResult = await submit("self", selfTx);
if (selfResult.admitted && selfResult.included) {
  note("self.recipientBalance", `${formatEther(await pub.getBalance({ address: recipient }))} ETH`);
}

// 3. Sponsored: [lean proof, secp proof, only_verify, pay, repay, calls]. The repay frame calls USDC; without a deployed
// USDC (--usdc) it targets a codeless address, which the call frame accepts as a no-op, so the pool decision is the same.
const usdc = (option("usdc") ?? "0x00000000000000000000000000000000000055d0") as Address;
if (option("usdc")) {
  // MockUSDC.mint is open: give the account USDC for the repay frame.
  const mintHash = await wallet.sendTransaction({ to: usdc, data: encodeFunctionData({ abi: parseAbi(["function mint(address to, uint256 amount)"]), functionName: "mint", args: [account, 1000n * 10n ** 6n] }) });
  await pub.waitForTransactionReceipt({ hash: mintHash, timeout: 90_000 });
  const balance = await call("eth_call", { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [account] }) }, "latest");
  note("account.usdc", `${BigInt(balance) / 10n ** 6n} USDC`);
}
const nonce2 = BigInt(await call("eth_getTransactionCount", account, "latest"));
const sponsored = buildV3({
  chainId, account, publicKey, nonce: nonce2, fees,
  calls: [paymentCall(recipient, parseEther("0.01"))],
  payment: { kind: "sponsor", sponsor, usdc, usdcPerEth: 3000n * 10n ** 6n },
});
const leanSigned = signHegota(sponsored.tx, lean);
const secp = await sign({ hash: sigHash(leanSigned), privateKey: sponsorKey, to: "hex" });
const sponsoredTx = fillSecpProof(leanSigned, sponsor, secp);
note("sponsored.shape", sponsoredTx.frames.map((f) => `${f.mode}/${f.flags}`).join(" "));
const sponsoredResult = await submit("sponsored", sponsoredTx);

results.chainIdHex = toHex(chainId);
if (args.includes("--json")) writeFileSync(resolve(import.meta.dirname, "smoke-result.json"), JSON.stringify(results, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2) + "\n");
const ok = selfResult.admitted && "receipt" in selfResult;
console.log(ok ? "\nself-paid frame transaction: accepted and included" : "\nself-paid frame transaction: FAILED");
console.log(sponsoredResult.admitted ? "sponsored frame transaction: admitted by the local pool" : "sponsored frame transaction: REJECTED by the local pool");
process.exit(ok ? 0 : 1);
