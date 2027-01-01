// Does this node's public mempool take Qrypt's transactions? Built with Qrypt's own codec and account v3, on the local devnet
// (spikes/local-devnet1/up.sh) or any other: the RPC and the chain id come from the command line and the node, not networks.json.
//   pnpm check:mempool [--rpc URL] [--rules ENVELOPE] [--deployer-key PATH] [--sponsor-key PATH] [--usdc ADDRESS | --deploy-usdc]
//
// 1. eth_chainId, the head advancing, and the Arachnid CREATE2 deployer.
// 2. A throwaway leanSPHINCS key's v3 account: deploy it with a plain type-2 transaction from the deployer, fund it, and
//    send one self-paid frame transaction. The pool must admit it and every frame must succeed, or this exits 1. The gas
//    station's transactions have the same validation prefix, so they need the same answer.
// 3. With test USDC, a second account without any ETH: the sponsor sends exactly what its payment lacks, and the payment repays
//    it, as the gas station does. Then the first account rotates its key and pays once more with the new one.
// 4. The sponsor's `pay` shape, which decides nothing by itself: a public pool is expected to refuse it (ADR 0005).
// Sends real transactions and spends a few thousandths of a test ETH of the deployer's at devnet prices. Key files default to .qpay/hegota-<role>.key
// (QRYPT_QPAY moves the directory). Keys are read from files and never printed.
import { readFileSync } from "node:fs";
import {
  bytesToHex, createPublicClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, formatEther, http, parseAbi, parseEther, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, sign } from "viem/accounts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";
import { ENVELOPE, ENVELOPES, encodeHegota, fillSecpProof, sigHash, txHash, type Envelope, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { signHegota, verifyHegota } from "../../packages/protocol/src/hegota-sign.ts";
import { CREATE2_DEPLOYER, decodeSigner, deployCalldataV3, identityV3, SIGNER_CALLDATA } from "../../packages/protocol/src/hegota-account/v3.ts";
import { buildV3, erc20TransferCall, paymentCall, prefixExecution, rotationCallsV3 } from "../../packages/protocol/src/hegota-account/tx-v3.ts";

const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const rpcUrl = option("rpc", "http://localhost:8545")!;
const keyFile = (role: string) => option(`${role}-key`, `${process.env.QRYPT_QPAY ?? ".qpay"}/hegota-${role}.key`)!;
const key = (role: string) => readFileSync(keyFile(role), "utf8").trim() as Hex;

const call = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
  const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string; data?: unknown } };
  if (body.error) throw Object.assign(Error(`${method}: ${body.error.message}`), { rpc: body.error });
  return body.result as T;
};
/** The transaction rules the node runs. The active network's by default. */
const envelope = option("rules", ENVELOPE) as Envelope;
if (!ENVELOPES.includes(envelope)) throw Error(`--rules is one of ${ENVELOPES.join(", ")}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const note = (k: string, v: unknown) => console.log(`${k}: ${typeof v === "string" ? v : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))}`);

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

const baseFee = BigInt((await call<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false)).baseFeePerGas);
const maxFeePerGas = baseFee * 2n + 10n ** 9n;
/** What each transaction pays the recipient, and enough for both and their fees: neither may cost a million gas. */
const PAYMENT = parseEther("0.0001");
const fundHash = await wallet.sendTransaction({ to: account, value: 4n * (PAYMENT + 1_000_000n * maxFeePerGas) });
await pub.waitForTransactionReceipt({ hash: fundHash, timeout: 90_000 });
note("funded", `${formatEther(await pub.getBalance({ address: account }))} ETH`);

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
  if (sent.toLowerCase() !== hash.toLowerCase()) note(`${label}.hashMismatch`, `the node calls it ${sent}, the codec ${hash}`);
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
  const succeeded = frames.length === tx.frames.length && failed.length === 0;
  note(`${label}.allFramesSucceeded`, String(succeeded));
  if (!succeeded) note(`${label}.receipt`, JSON.stringify(receipt));
  return { admitted: true as const, included: true as const, receipt, succeeded };
}

const fees = { maxFeePerGas };
const nonce = BigInt(await call("eth_getTransactionCount", account, "latest"));
const self = buildV3({ envelope, chainId, account, publicKey, nonce, fees, calls: [paymentCall(recipient, PAYMENT)], payment: { kind: "self" } });
const selfTx = signHegota(self.tx, lean);
const selfResult = await submit("self", selfTx);
if (selfResult.admitted && selfResult.included) {
  note("self.recipientBalance", `${formatEther(await pub.getBalance({ address: recipient }))} ETH`);
}

// 3. Sponsored: [lean proof, secp proof, only_verify, pay, repay, calls]. The repay frame calls USDC; without a deployed
// USDC (--usdc) it targets a codeless address, which the call frame accepts as a no-op, so the pool decision is the same.
async function deployUsdc(): Promise<Address> {
  const { bytecode } = JSON.parse(readFileSync("contracts/out/MockUSDC.sol/MockUSDC.json", "utf8")) as { bytecode: { object: Hex } };
  const hash = await wallet.sendTransaction({ data: bytecode.object, gas: 5_000_000n });
  return (await pub.waitForTransactionReceipt({ hash, timeout: 90_000 })).contractAddress!;
}
const real = args.includes("--deploy-usdc") ? await deployUsdc() : (option("usdc") as Address | undefined);
const usdc = real ?? "0x00000000000000000000000000000000000055d0";
const balanceOf = async (who: Address) => BigInt(await call("eth_call", { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [who] }) }, "latest"));
const results: [string, boolean][] = [["self-paid payment", selfResult.admitted && "receipt" in selfResult && !!selfResult.succeeded]];
if (real) {
  // MockUSDC.mint is open: give the account USDC for the repay frame.
  const mintHash = await wallet.sendTransaction({ to: usdc, data: encodeFunctionData({ abi: parseAbi(["function mint(address to, uint256 amount)"]), functionName: "mint", args: [account, 1000n * 10n ** 6n] }) });
  await pub.waitForTransactionReceipt({ hash: mintHash, timeout: 90_000 });
  note("account.usdc", `${(await balanceOf(account)) / 10n ** 6n} USDC`);

  // An account without ETH, paid for as the gas station does it.
  const lean2 = new LeanSphincs(Uint8Array.from(Buffer.from(generatePrivateKey().slice(2), "hex")));
  const pk2 = bytesToHex(lean2.publicKey);
  const { address: poor } = identityV3(pk2);
  await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: CREATE2_DEPLOYER, data: deployCalldataV3(pk2), gas: 1_500_000n }), timeout: 90_000 });
  await pub.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: usdc, data: encodeFunctionData({ abi: parseAbi(["function mint(address to, uint256 amount)"]), functionName: "mint", args: [poor, 100n * 10n ** 6n] }) }), timeout: 90_000 });
  const station = buildV3({
    envelope, chainId, account: poor, publicKey: pk2, nonce: 1n, fees,
    calls: [erc20TransferCall(usdc, recipient, 5n * 10n ** 6n)],
    payment: { kind: "station", sponsor, usdc, usdcPerEth: 3000n * 10n ** 6n, balance: 0n, topUpFeeWei: 0n },
  });
  const sponsorWallet = createWalletClient({ account: privateKeyToAccount(sponsorKey), chain, transport: http(rpcUrl) });
  await pub.waitForTransactionReceipt({ hash: await sponsorWallet.sendTransaction({ to: poor, value: station.topUp }), timeout: 90_000 });
  const before = await balanceOf(sponsor);
  const stationResult = await submit("station", signHegota(station.tx, lean2));
  const repaid = (await balanceOf(sponsor)) - before;
  note("station.repaid", `${repaid} of ${station.repay} USDC base units`);
  results.push(["gas station payment", stationResult.admitted && "receipt" in stationResult && !!stationResult.succeeded && repaid === station.repay && (await balanceOf(recipient)) === 5n * 10n ** 6n]);

  // The first account moves to a new key, then pays with it.
  const nextKey = new LeanSphincs(Uint8Array.from(Buffer.from(generatePrivateKey().slice(2), "hex")));
  const nextPk = bytesToHex(nextKey.publicKey);
  const at = async () => BigInt(await call("eth_getTransactionCount", account, "latest"));
  const rotation = buildV3({ envelope, chainId, account, publicKey, nonce: await at(), fees, ...rotationCallsV3(nextPk), payment: { kind: "self" } });
  const rotationResult = await submit("rotation", signHegota(signHegota(rotation.tx, lean), nextKey));
  const moved = decodeSigner(await call("eth_call", { to: account, data: SIGNER_CALLDATA }, "latest")).key === nextPk;
  results.push(["key rotation", rotationResult.admitted && "receipt" in rotationResult && !!rotationResult.succeeded && moved]);
  const after = buildV3({ envelope, chainId, account, publicKey: nextPk, nonce: await at(), fees, calls: [paymentCall(recipient, PAYMENT / 10n)], payment: { kind: "self" } });
  const afterResult = await submit("newKey", signHegota(after.tx, nextKey));
  results.push(["payment with the new key", afterResult.admitted && "receipt" in afterResult && !!afterResult.succeeded]);
}
const nonce2 = BigInt(await call("eth_getTransactionCount", account, "latest"));
const sponsored = buildV3({
  envelope, chainId, account, publicKey, nonce: nonce2, fees,
  calls: [paymentCall(recipient, PAYMENT)],
  payment: { kind: "sponsor", sponsor, usdc, usdcPerEth: 3000n * 10n ** 6n },
});
const leanSigned = signHegota(sponsored.tx, lean);
const secp = await sign({ hash: sigHash(leanSigned), privateKey: sponsorKey, to: "hex" });
const sponsoredTx = fillSecpProof(leanSigned, sponsor, secp);
note("sponsored.shape", sponsoredTx.frames.map((f) => `${f.mode}/${f.flags}`).join(" "));
const sponsoredResult = await submit("sponsored", sponsoredTx);

const ok = results.every(([, passed]) => passed);
console.log(`\nRules ${envelope}`);
for (const [what, passed] of results) console.log(`${passed ? "PASS" : "FAIL"} ${what}: ${passed ? "admitted, included, and every frame succeeded" : "see above"}`);
console.log(`note the sponsor's pay frame was ${sponsoredResult.admitted ? "admitted by this node, which says nothing about its peers" : "refused, as the public mempool rules say"}`);
process.exit(ok ? 0 : 1);
