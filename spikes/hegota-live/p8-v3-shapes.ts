// Probe 8: every account v3 shape the wallet sends, live on the network in networks.json, from a fresh account that
// holds only test USDC. The account is deployed the way onboarding does it (an EOA through the CREATE2 deployer).
// 1 USDC payment, 2 approveHash then ERC-1271, 3 atomic USDC->tEUR swap, 4 the same swap past its minimum
// (the batch rolls back, the repay stays), 5 rotation proved by both keys, 6 payment with the new key, all in the
// gas-station shape (an ETH top-up, then a self-paid transaction that repays in USDC), 7 self-paid USDC payment, 8 self-paid
// ETH payment, 9 replace-phrase sweep through the station.
// Spends test ETH and USDC from the devnet keys under .qpay/ (QRYPT_QPAY=<dir> elsewhere). Writes p8-v3-shapes.<network>.json.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createPublicClient, erc20Abi, http, keccak256, parseAbi, stringToHex, toHex, type Address, type Hex } from "viem";
import { chain, checkLive, eoa, read, waitReceipt, walletOf } from "../../scripts/lib/hegota-live.ts";
import { accountOf, feesOf, frameOk, paymentOf, receiptOf, sendV3, type Payer, type ReceiptV3 } from "../../scripts/lib/hegota-v3.ts";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import { network } from "../../packages/protocol/src/networks.ts";
import {
  CREATE2_DEPLOYER,
  ERC1271_MAGIC,
  TIP_WEI,
  approveHashCall,
  buildSweepV3,
  deployCalldataV3,
  erc20TransferCall,
  identityV3,
  isValidSignatureCalldata,
  maxCostV3,
  paymentCall,
  prefixExecution,
  rotationCallsV3,
  type CallV3,
} from "../../packages/protocol/src/hegota-account/index.ts";
import { decodeHegota, encodeHegota, fullHash, sigHash } from "../../packages/protocol/src/hegota.ts";
import { signHegota } from "../../packages/protocol/src/hegota-sign.ts";
import { LeanSphincs, SEED_LEN } from "../../packages/lean/hegota/protocol.ts";
import { findRoute, quote, swapCalls } from "../../app/src/lib/swap.ts";
import type { UniswapDeployment } from "../../app/src/lib/uniswap-v4.ts";

const USDC = deployment.usdc.toLowerCase() as Address;
const TEUR = deployment.tokens[0].address.toLowerCase() as Address;
const STATE_SLOT = 97_920n;
const client = createPublicClient({ chain, transport: http(chain.rpcUrls.default.http[0]) });
const sponsor = eoa("sponsor").account;
assert.equal(sponsor.address.toLowerCase(), deployment.sponsor.toLowerCase(), "the sponsor key under .qpay is the deployment's sponsor");
const deployer = walletOf(eoa("deployer").key);
const recipient = eoa("probe-recipient").account.address;

const dir = `.qpay/hegota-v3-probe/${network.name}-${Date.now()}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const newKey = (name: string) => {
  const seed = randomBytes(SEED_LEN);
  writeFileSync(`${dir}/${name}`, seed, { mode: 0o600 });
  return new LeanSphincs(seed);
};
const alice = newKey("alice");
const carol = newKey("carol");
const A = identityV3(toHex(alice.publicKey)).address;
console.log("account", A, "keys under", dir);

const usdcOf = (a: Address) => client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const teurOf = (a: Address) => client.readContract({ address: TEUR, abi: erc20Abi, functionName: "balanceOf", args: [a] });
const allowance = () => client.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [A, deployment.uniswap.permit2 as Address] });
const mint = parseAbi(["function mint(address,uint256)"]);

const rows: Record<string, unknown>[] = [];
/** What the last transaction itself repaid. The sponsor's balance also moves with everyone else's payments. */
let repaid = 0n;
const TOP_UP_FEE = 60_000n * TIP_WEI;
/** What /api/station does: sends the account exactly what its signed transaction lacks. */
async function fund(raw: Hex) {
  const value = maxCostV3(decodeHegota(raw)).account - (await accountOf(read, A)).eth;
  const top = await waitReceipt(await walletOf(eoa("sponsor").key).sendTransaction({ to: A, value }));
  rows.push({ label: "station-top-up", tx: top.transactionHash, block: Number(top.blockNumber), gasUsed: Number(top.gasUsed), wei: String(value) });
}
async function send(label: string, signer: LeanSphincs, payer: Payer, calls: CallV3[], o: { atomic?: boolean; extra?: LeanSphincs[] } = {}) {
  await checkLive();
  const sent = await sendV3({
    read,
    signer,
    account: A,
    calls,
    atomic: o.atomic,
    payer,
    extra: o.extra,
    fund,
    topUpFeeWei: TOP_UP_FEE,
  });
  const r = await receiptOf(read, sent.hash, 180_000);
  const row = {
    label,
    tx: sent.hash,
    block: Number(r.blockNumber),
    payer: r.payer,
    gasUsed: Number(r.gasUsed),
    frames: r.frameReceipts?.map((f) => f.outcome ?? Number(f.status)).join(","),
    prefix: Number(prefixExecution(sent.tx)),
    repayUsdc: Number(sent.repay) / 1e6,
  };
  rows.push(row);
  repaid = sent.repay;
  console.log(JSON.stringify(row));
  return r;
}
const ok = (r: ReceiptV3) => r.frameReceipts!.every(frameOk);

// 0. Onboard: deploy through the CREATE2 deployer and mint 100 test USDC. No ETH.
const deployed = await waitReceipt(await deployer.sendTransaction({ to: CREATE2_DEPLOYER, data: deployCalldataV3(toHex(alice.publicKey)), gas: 1_200_000n }));
assert.equal(deployed.status, "0x1");
await waitReceipt(await deployer.writeContract({ address: USDC, abi: mint, functionName: "mint", args: [A, 100_000_000n] }));
let state = await accountOf(read, A);
assert(state.deployed && state.key === toHex(alice.publicKey) && state.eth === 0n && state.usdc === 100_000_000n);
rows.push({ label: "deploy-eip1559", tx: deployed.transactionHash, block: Number(deployed.blockNumber), gasUsed: Number(deployed.gasUsed) });

// 1. USDC payment through the gas station.
let r = await send("station-usdc", alice, "station", [erc20TransferCall(USDC, recipient, 1_000_000n)]);
assert(ok(r));
assert.equal(r.payer?.toLowerCase(), A);
assert(repaid > 0n && 100_000_000n - (await usdcOf(A)) === 1_000_000n + repaid, "1 USDC sent, and the sponsor repaid in USDC");

// 2. approveHash, then ERC-1271.
const H = keccak256(stringToHex("Sign in to example.dapp, nonce 1"));
r = await send("approve-hash", alice, "station", [approveHashCall(H)]);
assert(ok(r));
const isValid = async (h: Hex) => (await read<Hex>("eth_call", { to: A, data: isValidSignatureCalldata(h) }, "latest")).slice(0, 10);
assert.equal(await isValid(H), ERC1271_MAGIC);
assert.equal(await isValid(keccak256("0x01")), "0xffffffff");

// 3. Atomic swap USDC -> tEUR through the Universal Router.
const u = deployment.uniswap as unknown as UniswapDeployment;
const route = findRoute(u, deployment.usdc as Address, deployment.tokens[0].address as Address)!;
const amountIn = 5_000_000n;
const q = await quote(client as never, u, route, amountIn);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const swap = (min: bigint): CallV3[] => {
  const calls = swapCalls(u, route, amountIn, min, deadline, { in: "USDC", out: "tEUR" });
  return calls.map((c, i) => ({ to: c.to, value: c.value ?? 0n, data: c.data ?? "0x", execution: c.gas!.execution, state: STATE_SLOT * (i === calls.length - 1 ? 4n : 2n) }));
};
const t0 = await teurOf(A);
r = await send("swap-atomic", alice, "station", swap((q.amountOut * 99n) / 100n), { atomic: true });
assert(ok(r));
assert((await teurOf(A)) - t0 >= (q.amountOut * 99n) / 100n, "swap paid out at least the minimum");

// 4. The same swap past its minimum: the batch rolls back, the repay outside it stays.
const usdc1 = await usdcOf(A);
r = await send("swap-atomic-rollback", alice, "station", swap(q.amountOut * 10n), { atomic: true });
const last = r.frameReceipts!.at(-1)!;
assert(last.outcome ? last.outcome === "failed" : Number(last.status) === 0, "the swap frame fails");
assert.equal(await allowance(), 0n, "the Permit2 approval rolled back");
assert.equal(usdc1 - (await usdcOf(A)), repaid, "the account lost only the repay");

// 5. Rotate to carol, proven by both keys.
r = await send("rotate", alice, "station", rotationCallsV3(toHex(carol.publicKey)).calls, { extra: [carol] });
assert(ok(r));
assert.equal((await accountOf(read, A)).key, toHex(carol.publicKey));

// 6. Payment signed by carol at the same address.
r = await send("payment-new-key", carol, "station", [erc20TransferCall(USDC, recipient, 1_000_000n)]);
assert(ok(r));

// 7. The account's own ETH, enough for the fee: nothing to top up, nothing to repay.
await waitReceipt(await deployer.sendTransaction({ to: A, value: 10n ** 15n }));
r = await send("self-paid-usdc", carol, "self", [erc20TransferCall(USDC, recipient, 1_000_000n)]);
assert(ok(r));
assert.equal(r.payer?.toLowerCase(), A);

// 8. Self-paid ETH payment.
r = await send("self-paid-eth", carol, "self", [paymentCall(recipient, 10n ** 14n)]);
assert(ok(r));
assert.equal(r.payer?.toLowerCase(), A);

// 9. Replace recovery phrase: sweep USDC, tEUR and the ETH to a fresh account in one atomic batch, the station paying the fee.
state = await accountOf(read, A);
const dest = identityV3(toHex(newKey("dave").publicKey)).address;
const sweep = buildSweepV3(
  { chainId: network.chainId, account: A, publicKey: toHex(carol.publicKey), nonce: state.nonce, fees: await feesOf(read), payment: paymentOf("station", state.eth, TOP_UP_FEE) },
  dest,
  { eth: state.eth, tokens: [{ token: USDC, amount: state.usdc }, { token: TEUR, amount: await teurOf(A) }] },
);
const signed = signHegota(sweep.tx, carol);
await fund(encodeHegota(signed));
const hash = (await read<Hex>("eth_sendRawTransaction", encodeHegota(signed))).toLowerCase() as Hex;
assert([sigHash(signed), fullHash(signed)].includes(hash));
r = await receiptOf(read, hash, 180_000);
assert(ok(r));
assert.equal(await usdcOf(A), 0n);
assert.equal(await teurOf(A), 0n);
assert.equal(BigInt(await read("eth_getBalance", dest, "latest")), state.eth, "all of its own ETH moved; what is left is unused fee");
rows.push({ label: "sweep", tx: hash, block: Number(r.blockNumber), gasUsed: Number(r.gasUsed), frames: r.frameReceipts?.map((f) => f.outcome ?? Number(f.status)).join(","), repayUsdc: Number(sweep.repay) / 1e6 });
console.log(JSON.stringify(rows.at(-1)));

const out = `spikes/hegota-live/p8-v3-shapes.${network.name}.json`;
writeFileSync(out, JSON.stringify({ network: network.name, chainId: String(network.chainId), account: A, rows }, null, 1) + "\n");
console.log("PASS all v3 shapes live; wrote", out);
