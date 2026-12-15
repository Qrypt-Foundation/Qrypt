// Probe 6: every v2 account shape the wallet sends, live on Hegotá devnet-0, from a fresh account that holds only USDC.
// 1 sponsored first spend (deploy + USDC payment + USDC repay), 2 approveHash, 3 atomic USDC->tEUR swap,
// 4 atomic swap that fails (approval rolls back, repay stays), 5 rotation, 6 payment with the new key,
// 7 type-2 ETH in from an EOA, 8 self-paid ETH payment.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createPublicClient, erc20Abi, http, keccak256, parseAbi, stringToHex, toHex, type Address, type Hex } from "viem";
import { chain, checkLive, eoa, read, waitReceipt, walletOf, type Receipt } from "../../scripts/lib/hegota-live.ts";
import deployment from "../../deployments/705632405.json" with { type: "json" };
import {
  approveHashCall,
  buildV2,
  erc20TransferCall,
  fillSponsorProof,
  identityV2,
  paymentCall,
  rotationCalls,
  RUNTIME_V2,
  sponsorDigest,
  validationPrefix,
  type CallV2,
} from "../../packages/protocol/src/hegota-account/v2.ts";
import { encodeHegota, hegotaHashes, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { LeanSphincs, SEED_LEN, signHegota } from "../../packages/lean/hegota/protocol.ts";
import { findRoute, quote, swapCalls } from "../../app/src/lib/swap.ts";
import type { UniswapDeployment } from "../../app/src/lib/uniswap-v4.ts";

const TIP = BigInt(process.env.TIP_WEI ?? 50_000_000n); // 0.05 gwei
const USDC = deployment.usdc as Address;
const TEUR = deployment.tokens[0].address as Address;
const STATE_SLOT = 97_920n;
const client = createPublicClient({ chain, transport: http(chain.rpcUrls.default.http[0]) });
const sponsor = eoa("sponsor").account;
const onboard = walletOf(eoa("onboard").key);
const deployer = walletOf(eoa("deployer").key);
const recipient = eoa("probe-recipient").account.address;

const dir = `.qpay/hegota-v2-probe/${Date.now()}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const newKey = (name: string) => {
  const seed = randomBytes(SEED_LEN);
  writeFileSync(`${dir}/${name}`, seed, { mode: 0o600 });
  return new LeanSphincs(seed);
};
const alice = newKey("alice");
const carol = newKey("carol");
const A = identityV2(toHex(alice.publicKey));
console.log("account", A.address, "keys under", dir);

const usdcOf = (a: Address) => client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const teurOf = (a: Address) => client.readContract({ address: TEUR, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const allowance = () => client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [A.address, deployment.uniswap.permit2 as Address] });
const sponsorFeeUsdc = (tx: HegotaTx) => (tx.maxFee * BigInt(deployment.usdcPerEth) + 10n ** 18n - 1n) / 10n ** 18n;

const rows: Record<string, unknown>[] = [];
async function send(label: string, signer: LeanSphincs, extra: LeanSphincs[], over: { calls: CallV2[]; sponsored: boolean; extraProofs?: Hex[] }): Promise<Receipt> {
  const head = await checkLive();
  const nonce = BigInt(await read("eth_getTransactionCount", A.address, "latest"));
  const active = (await read("eth_getCode", A.address, "latest")) === RUNTIME_V2;
  const base = {
    pk: toHex(signer.publicKey),
    account: A.address,
    chainId: BigInt(chain.id),
    nonce,
    active,
    maxFeePerGas: BigInt(head.baseFeePerGas) * 2n + TIP,
    priorityFeePerGas: TIP,
    extraProofs: over.extraProofs,
    sponsor: over.sponsored ? sponsor.address : undefined,
  };
  let calls = over.calls;
  if (over.sponsored) {
    // The repay amount depends on maxFee, which depends on the calls; one fixed point is enough since repay gas is fixed.
    const probe = buildV2({ ...base, calls: [erc20TransferCall(USDC, sponsor.address, 1n), ...calls] });
    calls = [erc20TransferCall(USDC, sponsor.address, sponsorFeeUsdc(probe)), ...calls];
  }
  let tx = buildV2({ ...base, calls });
  for (const s of [signer, ...extra]) tx = signHegota(tx, s);
  if (over.sponsored) tx = fillSponsorProof(tx, await sponsor.sign({ hash: sponsorDigest(tx) }));
  const { txHash } = hegotaHashes(tx);
  const sent = await read("eth_sendRawTransaction", encodeHegota(tx)).catch((e: Error) => "REJECTED " + e.message.split("\n")[0]);
  if (sent !== txHash) throw Error(`${label}: ${sent}`);
  const r = await waitReceipt(txHash, 120_000);
  const row = {
    label,
    tx: txHash,
    block: Number(r.blockNumber),
    status: r.status,
    payer: r.payer,
    gasUsed: Number(r.gasUsed),
    frames: r.frameReceipts?.map((f) => Number(f.status)).join(","),
    prefix: Number(validationPrefix(tx).proofAndVerify),
    repayUsdc: over.sponsored ? Number(BigInt("0x" + calls[0].data.slice(-64))) / 1e6 : 0,
  };
  rows.push(row);
  console.log(JSON.stringify(row));
  return r;
}
const frameStatuses = (r: Receipt) => r.frameReceipts!.map((f) => Number(f.status));
const lastFrames = (r: Receipt, n: number) => frameStatuses(r).slice(-n);

// 0. Onboard: test USDC to the counterfactual address. No ETH.
await waitReceipt(await onboard.writeContract({ address: USDC, abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [A.address, 100_000_000n] }));
assert.equal(await usdcOf(A.address), 100_000_000n);
assert.equal(await read("eth_getBalance", A.address, "latest"), "0x0");

// 1. Sponsored first spend.
const sp0 = await usdcOf(sponsor.address);
let r = await send("first-spend-sponsored", alice, [], { sponsored: true, calls: [erc20TransferCall(USDC, recipient, 1_000_000n)] });
assert.equal(r.status, "0x1");
assert.equal(r.payer?.toLowerCase(), sponsor.address.toLowerCase());
assert.deepEqual(lastFrames(r, 2), [1, 1]);
assert.equal(await read("eth_getCode", A.address, "latest"), RUNTIME_V2);
assert.equal(await read("eth_getBalance", A.address, "latest"), "0x0");
assert((await usdcOf(sponsor.address)) > sp0, "sponsor repaid in USDC");

// 2. approveHash, then ERC-1271.
const H = keccak256(stringToHex("Sign in to example.dapp, nonce 1"));
r = await send("approve-hash", alice, [], { sponsored: true, calls: [approveHashCall(H)] });
assert.deepEqual(lastFrames(r, 2), [1, 1]);
const isValid = (h: Hex) =>
  client.readContract({ address: A.address, abi: parseAbi(["function isValidSignature(bytes32,bytes) view returns (bytes4)"]), functionName: "isValidSignature", args: [h, "0x"] });
assert.equal(await isValid(H), "0x1626ba7e");
assert.equal(await isValid(keccak256("0x01")), "0xffffffff");

// 3. Atomic swap USDC -> tEUR through the Universal Router.
const u = deployment.uniswap as unknown as UniswapDeployment;
const route = findRoute(u, USDC, TEUR)!;
const amountIn = 5_000_000n;
const q = await quote(client as never, u, route, amountIn);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const asV2 = (min: bigint): CallV2[] => {
  const calls = swapCalls(u, route, amountIn, min, deadline, { in: "USDC", out: "tEUR" });
  return calls.map((c, i) => ({
    to: c.to,
    value: c.value ?? 0n,
    data: c.data,
    execution: c.gas!.execution,
    state: STATE_SLOT * (i === calls.length - 1 ? 4n : 2n),
    batchWithNext: i < calls.length - 1,
  }));
};
const t0 = await teurOf(A.address);
r = await send("swap-atomic", alice, [], { sponsored: true, calls: asV2((q.amountOut * 99n) / 100n) });
assert.deepEqual(lastFrames(r, 4), [1, 1, 1, 1]);
const gained = (await teurOf(A.address)) - t0;
assert(gained >= (q.amountOut * 99n) / 100n, "swap paid out at least the minimum");
console.log("swap", Number(amountIn) / 1e6, "USDC ->", Number(gained) / 1e6, "tEUR");

// 4. Same swap with an impossible minimum: the whole batch rolls back, the repay (outside the batch) stays.
const sp1 = await usdcOf(sponsor.address);
const usdc1 = await usdcOf(A.address);
r = await send("swap-atomic-rollback", alice, [], { sponsored: true, calls: asV2(q.amountOut * 10n) });
assert.equal(frameStatuses(r).at(-1), 0, "the swap frame fails");
assert.equal(await allowance(), 0n, "the Permit2 approval rolled back");
assert((await usdcOf(sponsor.address)) > sp1, "repay outside the batch still landed");
assert.equal(usdc1 - (await usdcOf(A.address)), (await usdcOf(sponsor.address)) - sp1, "the account lost only the repay");

// 5. Rotate to carol, proven by both keys.
r = await send("rotate", alice, [carol], { sponsored: true, ...rotationCalls(toHex(carol.publicKey)) });
assert.deepEqual(lastFrames(r, 2), [1, 1]);
const [, keyHash] = await client.readContract({
  address: A.address,
  abi: parseAbi(["function signer() view returns (address, bytes32)"]),
  functionName: "signer",
});
assert.equal(keyHash, keccak256(carol.publicKey));

// 6. Payment signed by carol at the same address.
r = await send("payment-new-key", carol, [], { sponsored: true, calls: [erc20TransferCall(USDC, recipient, 1_000_000n)] });
assert.deepEqual(lastFrames(r, 2), [1, 1]);

// 7. Type-2 ETH in from an EOA.
const ethIn = await deployer.sendTransaction({ to: A.address, value: 10n ** 16n });
const inR = await waitReceipt(ethIn);
assert.equal(inR.status, "0x1");
rows.push({ label: "eth-in-type2", tx: ethIn, block: Number(inR.blockNumber), status: inR.status, gasUsed: Number(inR.gasUsed) });
console.log(JSON.stringify(rows.at(-1)));

// 8. Self-paid ETH payment with the new key.
r = await send("self-paid-eth", carol, [], { sponsored: false, calls: [paymentCall(recipient, 10n ** 15n)] });
assert.equal(r.payer?.toLowerCase(), A.address);
assert.deepEqual(lastFrames(r, 1), [1]);

writeFileSync("spikes/hegota-live/p6-v2-shapes.json", JSON.stringify({ account: A.address, tipWei: TIP.toString(), rows }, null, 1) + "\n");
console.log("PASS all v2 shapes live; wrote spikes/hegota-live/p6-v2-shapes.json");
