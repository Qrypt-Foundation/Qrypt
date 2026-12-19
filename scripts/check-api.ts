// Qrypt's serverless API against the live Hegotá network in networks.json, without a browser. The route handlers run in-process (they are
// plain `Request -> Response` functions) with SPONSOR_KEY and ONBOARD_KEY loaded from the devnet keys under .qpay/, which are
// never printed. Everything uses fresh leanSPHINCS keys whose seeds go to .qpay/hegota-api-check/<time>/ (disposable).
//
//   pnpm check:api
//
// Proves: the RPC relay's allowlist; GET /api/sponsor; /api/onboard (deploy + 100 USDC, idempotent); /api/sponsor refusing
// bad transactions and co-signing a good one that lands on chain with the sponsor as payer and the USDC repay paid, for both
// an already deployed account and a first spend that deploys; /api/recovery and /api/push with leanSPHINCS auth.
// Also proves the abuse limits: the per-IP onboarding limit and the sponsor's daily spend cap, counted under a throwaway
// LIMITS_PREFIX that is deleted at the end.
// Recovery and push need Vercel Blob (BLOB_READ_WRITE_TOKEN in .env.local); without it they fall back to the auth decision.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { del, get, list } from "@vercel/blob";
import { concat, hashMessage, keccak256, toHex, type Address, type Hex } from "viem";
import { hegotaHashes, encodeHegota, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { runtimeCode as v1Runtime, identity as v1Identity } from "../packages/protocol/src/hegota-account/index.ts";
import { authorizeAccount, accountHoldsKey } from "../packages/protocol/src/hegota-account/server.ts";
import { buildSponsored, repayUsdc } from "../packages/protocol/src/hegota-account/sponsor.ts";
import {
  buildV2,
  erc20TransferCall,
  fillSponsorProof,
  identityV2,
  RUNTIME_V2,
  SECP256K1_VERIFIER,
  type CallV2,
} from "../packages/protocol/src/hegota-account/v2.ts";
import { LeanSphincs, SEED_LEN, signDigest, signHegota, LEANSPHINCS_VERIFIER } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { pushMessage, pushPath, type PushRecord } from "../app/src/lib/push-format.ts";
import { eoa, waitReceipt, walletOf, type Receipt } from "./lib/hegota-live.ts";

process.env.SPONSOR_KEY ??= eoa("sponsor").key;
process.env.ONBOARD_KEY ??= eoa("onboard").key;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.LIMITS_PREFIX = `limits-check/${Date.now()}`; // never count against the real limits

const { GET: sponsorInfo, POST: sponsorRoute } = await import("../app/api/sponsor.ts");
const { POST: onboardRoute } = await import("../app/api/onboard.ts");
const { POST: relayRoute } = await import("../app/api/hegota.ts");
const { PUT: recoveryPut, GET: recoveryGet } = await import("../app/api/recovery.ts");
const { POST: pushRoute } = await import("../app/api/push.ts");
const limits = await import("../app/api/_limits.ts");
const { accountSigned } = await import("../app/api/_account-auth.ts");
const { chain: cfg } = await import("../app/api/_chain.ts");

let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const note = (msg: string) => console.log(`     ${msg}`);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const send = async (handler: (r: Request) => Promise<Response> | Response, method: string, body?: unknown, url = "http://localhost/api", headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> => {
  const res = await handler(
    new Request(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: res.status, body: (await res.json()) as Json };
};
const post = (handler: (r: Request) => Promise<Response> | Response, body: unknown) => send(handler, "POST", body);

/** An RPC call through the relay, as the browser makes it. */
const relayCall = (method: string, ...params: unknown[]) => post(relayRoute, { jsonrpc: "2.0", id: 1, method, params });
const relay = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
  const r = await relayCall(method, ...params);
  if (r.body.error) throw Error(`${method}: ${r.body.error.message}`);
  return r.body.result as T;
};

const dir = `.qpay/hegota-api-check/${Date.now()}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const newKey = (name: string) => {
  const seed = randomBytes(SEED_LEN);
  writeFileSync(`${dir}/${name}`, seed, { mode: 0o600 });
  const signer = new LeanSphincs(seed);
  const pk = toHex(signer.publicKey);
  return { signer, pk, ...identityV2(pk) };
};
const alice = newKey("alice"); // onboarded through /api/onboard, so already deployed
const bob = newKey("bob"); // funded with USDC only: its first spend deploys it
const carol = newKey("carol"); // nothing at all
const dave = newKey("dave"); // refused by the onboarding limit from one network, onboarded from another
const erin = newKey("erin"); // refused through x-real-ip
console.log(`keys under ${dir}`);

const usdcOf = async (a: Address) =>
  BigInt(await relay("eth_call", { to: cfg.usdc, data: concat(["0x70a08231", a.slice(2).padStart(64, "0") as Hex]) }, "latest"));
const ethOf = async (a: Address) => BigInt(await relay("eth_getBalance", a, "latest"));
const codeOf = (a: Address) => relay<Hex>("eth_getCode", a, "latest");
const head = async () => BigInt(((await relay<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false)).baseFeePerGas));

const sign = (tx: HegotaTx, ...keys: { signer: LeanSphincs }[]) => keys.reduce((t, k) => signHegota(t, k.signer), tx);
const terms = { sponsor: cfg.sponsor, usdc: cfg.usdc, usdcPerEth: cfg.usdcPerEth };
const DEAD: Address = "0x000000000000000000000000000000000000dEaD";
const TIP = 50_000_000n;

// ---- 0. The account authorization decision, with synthetic chain state ------------------------------------------------
{
  const other = newKey("other");
  const digest = hashMessage("hello");
  const signed = (k: { signer: LeanSphincs }) => signDigest(k.signer, digest);
  const word = (verifier: Address, keyHash: Hex) => concat([("0x" + verifier.slice(2).padStart(64, "0")) as Hex, keyHash]);
  const v2 = (code: Hex, signerWord: Hex | null, who = alice, by = alice) =>
    authorizeAccount({ account: who.address, code, signerWord, pk: by.pk, digest, signature: signed(by) });
  const ok = (r: { ok: boolean }) => r.ok;
  check(ok(v2(RUNTIME_V2, word(LEANSPHINCS_VERIFIER, keccak256(alice.pk)))), "auth: v2 account, key matches signer()");
  check(!ok(v2(RUNTIME_V2, word(SECP256K1_VERIFIER, keccak256(alice.pk)))), "auth: v2 account rotated to secp256k1 is refused");
  check(!ok(v2(RUNTIME_V2, word(LEANSPHINCS_VERIFIER, keccak256(other.pk)))), "auth: v2 account rotated to another lean key refuses the old key");
  check(!ok(authorizeAccount({ account: alice.address, code: RUNTIME_V2, signerWord: word(LEANSPHINCS_VERIFIER, keccak256(alice.pk)), pk: other.pk, digest, signature: signed(other) })), "auth: another key cannot sign for the account");
  check(ok(v2("0x", null)), "auth: undeployed v2 account, address commits to the key");
  check(!ok(v2("0x", null, alice, other)), "auth: undeployed v2 account refuses another key");
  const legacy = v1Identity(alice.pk);
  const asV1 = (code: Hex, by = alice) => authorizeAccount({ account: legacy.address, code, signerWord: null, pk: by.pk, digest, signature: signed(by) });
  check(ok(asV1("0x")), "auth: undeployed legacy v1 address");
  check(ok(asV1(v1Runtime(alice.pk))), "auth: deployed legacy v1 account");
  check(!ok(asV1(v1Runtime(alice.pk), other)), "auth: legacy v1 account refuses another key");
  check(!ok(asV1("0x6001600055")), "auth: unknown account code is refused");
  check(!ok(authorizeAccount({ account: alice.address, code: "0x", signerWord: null, pk: alice.pk, digest, signature: signed(alice).replace(/.$/, signed(alice).endsWith("0") ? "1" : "0") as Hex })), "auth: a corrupted signature is refused");
  check(!ok(authorizeAccount({ account: alice.address, code: "0x", signerWord: null, pk: alice.pk, digest: hashMessage("other"), signature: signed(alice) })), "auth: a signature of another message is refused");
  check(!accountHoldsKey({ account: alice.address, code: "0x", signerWord: null }, "0x1234").ok, "auth: malformed pk is refused");
}

// ---- 1. The relay ----------------------------------------------------------------------------------------------------
check((await relay("eth_chainId")) === toHex(cfg.chainId), "relay: eth_chainId");
const refused = async (method: string, ...params: unknown[]) => (await relayCall(method, ...params)).status === 400;
check(await refused("eth_sendTransaction", {}), "relay refuses eth_sendTransaction");
check(await refused("eth_sendRawTransaction", "0x02f8"), "relay refuses a type-2 raw transaction");
check(await refused("eth_getBlockByNumber", "latest", true), "relay refuses full-transaction blocks");
check(await refused("eth_getLogs", { fromBlock: "0x1", toBlock: "0x1000" , address: cfg.usdc }), "relay caps the eth_getLogs block range");
check(await refused("eth_getLogs", { fromBlock: "0x1", toBlock: "0x10" }), "relay refuses an unfiltered eth_getLogs");
check(await refused("eth_call", { to: cfg.usdc, data: "0x", from: DEAD, extra: 1 }, "latest"), "relay refuses unknown eth_call fields");
check(await refused("eth_call", { to: cfg.usdc, data: "0x" }, "latest", { [cfg.usdc]: { code: "0x" } }), "relay refuses eth_call state overrides");
{
  const num = Number(BigInt(await relay("eth_blockNumber")));
  const logs = await relay<unknown[]>("eth_getLogs", { fromBlock: toHex(num - 50), toBlock: "latest", address: [cfg.usdc] });
  check(Array.isArray(logs), `relay: eth_getLogs over 50 blocks to "latest" (${logs.length} logs)`);
  check(Array.isArray(await relay("eth_getLogs", { fromBlock: toHex(num + 5), toBlock: "latest", address: cfg.usdc })), "relay: a range that starts after the head is empty");
  const big = await post(relayRoute, { jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: ["0x06" + "00".repeat(40_000)] });
  check(big.status === 400 || big.status === 413, "relay refuses an oversized transaction");
}

// ---- 2. GET /api/sponsor ---------------------------------------------------------------------------------------------
{
  const info = await send(sponsorInfo, "GET");
  check(
    info.status === 200 && info.body.sponsor === cfg.sponsor && info.body.usdc === cfg.usdc && info.body.usdcPerEth === "3000000000",
    `GET /api/sponsor -> ${info.body.sponsor}, USDC ${info.body.usdc}, ${Number(BigInt(info.body.usdcPerEth)) / 1e6} USDC per ETH`,
  );
}

// ---- 3. /api/onboard -------------------------------------------------------------------------------------------------
{
  check((await post(onboardRoute, { pk: "0x1234" })).status === 400, "onboard refuses a malformed pk");
  check(limits.onboardLimit() === 5 && limits.sponsorCapWei() === 5n * 10n ** 16n, "the default limits are 5 new wallets per network a day and 0.05 ETH of sponsored fees a day");
  process.env.ONBOARD_IP_LIMIT = "1"; // one new wallet per network, to exercise the limit without deploying five
  const network = (ip: string) => ({ "x-forwarded-for": `${ip}, 10.0.0.1` });
  const onboard = (pk: Hex, ip: string) => send(onboardRoute, "POST", { pk }, "http://localhost/api", network(ip));
  const started = Date.now();
  const first = await onboard(alice.pk, "203.0.113.7");
  check(first.status === 200 && first.body.created === true && first.body.account === alice.address, `onboard deployed ${alice.address} in ${Math.round((Date.now() - started) / 1000)} s`);
  check((await codeOf(alice.address)) === RUNTIME_V2, "onboarded account runs RUNTIME_V2");
  const fromBlock = toHex(BigInt(await relay("eth_blockNumber")) - 60n);
  const mints = await relay<{ transactionHash: Hex; blockNumber: Hex }[]>("eth_getLogs", {
    fromBlock,
    toBlock: "latest",
    address: cfg.usdc,
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", null, "0x" + alice.address.slice(2).padStart(64, "0")],
  });
  note(`starter USDC mint ${mints[0]?.transactionHash} in block ${Number(mints[0]?.blockNumber)}`);
  check((await usdcOf(alice.address)) === 100_000_000n, "onboarded account holds 100 USDC");
  check((await ethOf(alice.address)) === 0n, "onboarded account holds no ETH");
  const again = await onboard(alice.pk, "203.0.113.7");
  check(again.status === 200 && again.body.created === false && again.body.account === alice.address, "onboard is idempotent (created: false), and does not count against the limit");
  check((await usdcOf(alice.address)) === 100_000_000n, "the repeat onboarding minted nothing");
  // The limit: the same network's second new wallet is refused, with the sentence the app shows, and nothing is deployed.
  const over = await onboard(dave.pk, "203.0.113.7");
  check(over.status === 429 && over.body.code === "onboard-limit" && over.body.error === "Too many new wallets from this network today.", `a second new wallet from the same network is refused (${over.status}: ${over.body.error})`);
  check((await codeOf(dave.address)) === "0x" && (await usdcOf(dave.address)) === 0n, "the refused wallet was not deployed or funded");
  check((await onboard(dave.pk, "203.0.113.8")).status === 200, "another network can still onboard the same wallet");
  check((await usdcOf(dave.address)) === 100_000_000n, "and its wallet got the starter USDC");
  const viaRealIp = await send(onboardRoute, "POST", { pk: erin.pk }, "http://localhost/api", { "x-real-ip": "203.0.113.8" });
  check(viaRealIp.status === 429 && viaRealIp.body.code === "onboard-limit", "x-real-ip is used when x-forwarded-for is absent, and counts the same network");
  delete process.env.ONBOARD_IP_LIMIT;
}

// ---- 4. /api/sponsor -------------------------------------------------------------------------------------------------
const baseFee = await head();
const feeParams = { chainId: cfg.chainId, maxFeePerGas: baseFee * 2n + TIP, priorityFeePerGas: TIP };
const nonceOf = async (a: Address) => BigInt(await relay("eth_getTransactionCount", a, "latest"));
const pay = (amount = 1_000_000n): CallV2[] => [erc20TransferCall(cfg.usdc, DEAD, amount)];
/** A sponsored spend from `who`, built like the wallet does, signed by `who` (or `by`), with the sponsor proof still zero. */
const sponsoredFor = async (who: typeof alice, over: { by?: typeof alice; nonce?: bigint; active?: boolean; chainId?: bigint; maxFeePerGas?: bigint } = {}) => {
  const active = over.active ?? (await codeOf(who.address)) === RUNTIME_V2;
  return buildSponsored(
    { pk: (over.by ?? who).pk, account: who.address, ...feeParams, ...(over.chainId ? { chainId: over.chainId } : {}), ...(over.maxFeePerGas ? { maxFeePerGas: over.maxFeePerGas, priorityFeePerGas: undefined } : {}), nonce: over.nonce ?? (await nonceOf(who.address)), active, calls: pay() },
    terms,
  ).tx;
};
const ask = (tx: HegotaTx) => post(sponsorRoute, { tx: encodeHegota(tx) });
const refusal = async (what: string, tx: HegotaTx, pattern: RegExp, status = 422) => {
  const r = await ask(tx);
  check(r.status === status && pattern.test(r.body.error ?? ""), `sponsor refuses ${what} (${r.status}: ${r.body.error})`);
};

{
  const unsigned = await sponsoredFor(alice);
  const good = sign(unsigned, alice);
  const repay = repayUsdc(good.maxFee, cfg.usdcPerEth);
  note(`first-spend shape: ${good.frames.length} frames, maxFee ${good.maxFee} wei, repay ${Number(repay) / 1e6} USDC`);

  // Without a repay, with a low repay.
  const noRepay = sign(buildV2({ pk: alice.pk, account: alice.address, ...feeParams, nonce: await nonceOf(alice.address), active: true, sponsor: cfg.sponsor, calls: pay() }), alice);
  await refusal("a transaction with no repay", noRepay, /repay USDC/);
  const lowRepay = sign(
    buildV2({ pk: alice.pk, account: alice.address, ...feeParams, nonce: await nonceOf(alice.address), active: true, sponsor: cfg.sponsor, calls: [erc20TransferCall(cfg.usdc, cfg.sponsor, 1n), ...pay()] }),
    alice,
  );
  await refusal("a repay below the maximum fee", lowRepay, /repay below/);
  // Lean signature problems.
  await refusal("an unsigned transaction (zero lean signature)", unsigned, /no valid leanSPHINCS signature/);
  const flipped = { ...good, frames: good.frames.map((f, i) => (i === 0 ? { ...f, data: (f.data.slice(0, -2) + (f.data.endsWith("00") ? "01" : "00")) as Hex } : f)) };
  await refusal("a corrupted lean signature", flipped, /no valid leanSPHINCS signature/);
  const wrongKey = sign(await sponsoredFor(alice, { by: bob }), bob);
  await refusal("a valid signature from a key that is not the account's", wrongKey, /current key/);
  await refusal("a signature replayed onto another sender", { ...good, sender: bob.address, nonce: 0n }, /does not belong|no valid/);
  // Chain, nonce, balance, caps, other frames.
  await refusal("the wrong chain", sign(await sponsoredFor(alice, { chainId: cfg.chainId + 1n }), alice), /wrong chain/);
  await refusal("a stale nonce", sign(await sponsoredFor(alice, { nonce: (await nonceOf(alice.address)) + 2n }), alice), /stale nonce/, 409);
  await refusal("a fee above the sponsor's cap", sign(await sponsoredFor(alice, { maxFeePerGas: 10n ** 12n }), alice), /maximum fee above/);
  const withDefault: HegotaTx = {
    ...unsigned,
    frames: [
      ...unsigned.frames.slice(0, -2),
      { mode: 0, flags: 0, target: cfg.usdc, execution: 50_000n, state: 0n, value: 0n, data: "0x" },
      ...unsigned.frames.slice(-2),
    ],
  };
  await refusal("an extra DEFAULT frame", sign(withDefault, alice), /DEFAULT frame/);
  await refusal("an account with no USDC", sign(await sponsoredFor(carol), carol), /holds 0 USDC/);
  const sponsorless: HegotaTx = { ...good, frames: good.frames.filter((f) => !(f.mode === 3 && f.target === SECP256K1_VERIFIER)) };
  await refusal("a transaction with the sponsor's proof frame removed", sign(sponsorless, alice), /sponsor's secp256k1 proof/);

  // The good one.
  const ok = await ask(good);
  check(ok.status === 200 && /^0x[0-9a-f]{130}$/i.test(ok.body.signature ?? ""), `sponsor co-signs a sponsored spend (${ok.status})`);
  const aliceUsdc0 = await usdcOf(alice.address);
  const final = fillSponsorProof(good, ok.body.signature as Hex);
  const { txHash } = hegotaHashes(final);
  check((await relay("eth_sendRawTransaction", encodeHegota(final))) === txHash, `relay accepted the type-6 transaction ${txHash}`);
  const receipt = await waitReceipt(txHash, 420_000);
  check(receipt.frameReceipts?.length === final.frames.length && receipt.frameReceipts.every((f) => f.status === "0x1"), `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
  check(receipt.payer?.toLowerCase() === cfg.sponsor.toLowerCase(), "the sponsor is the payer");
  const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const word = (a: Address) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
  const repaid = receipt.logs.some(
    (l) => l.address.toLowerCase() === cfg.usdc.toLowerCase() && l.topics[0] === transfer && l.topics[1] === word(alice.address) && l.topics[2] === word(cfg.sponsor) && BigInt(l.data) === repay,
  );
  check(repaid, `the sponsor was repaid ${Number(repay) / 1e6} USDC (Transfer log in the receipt)`);
  check(aliceUsdc0 - (await usdcOf(alice.address)) === repay + 1_000_000n, "the account paid the repay plus the 1 USDC it sent");
  check((await ethOf(alice.address)) === 0n, "the account still holds no ETH");
  const replay = await ask(good);
  check(replay.status === 409, `the same transaction again is refused as stale (${replay.status})`);
}

// A first spend that deploys the account.
{
  const mint = "0x40c10f19" + bob.address.slice(2).padStart(64, "0") + (100_000_000n).toString(16).padStart(64, "0");
  const minted = await waitReceipt(await walletOf(eoa("onboard").key).sendTransaction({ to: cfg.usdc, data: mint as Hex, gas: 300_000n, maxFeePerGas: baseFee * 2n + TIP, maxPriorityFeePerGas: TIP }), 420_000);
  check(minted.status === "0x1" && (await codeOf(bob.address)) === "0x", "a second account holds USDC and is not deployed yet");
  const unsigned = await sponsoredFor(bob);
  check(unsigned.frames.some((f) => f.mode === 0), "its first spend carries the deploy frame");
  const good = sign(unsigned, bob);
  const ok = await ask(good);
  check(ok.status === 200, `sponsor co-signs a first spend that deploys (${ok.status}${ok.body.error ? ": " + ok.body.error : ""})`);
  const final = fillSponsorProof(good, ok.body.signature as Hex);
  const { txHash } = hegotaHashes(final);
  check((await relay("eth_sendRawTransaction", encodeHegota(final))) === txHash, `relay accepted ${txHash}`);
  const receipt: Receipt = await waitReceipt(txHash, 420_000);
  check(receipt.frameReceipts?.length === final.frames.length && receipt.frameReceipts.every((f) => f.status === "0x1"), `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
  check(receipt.payer?.toLowerCase() === cfg.sponsor.toLowerCase() && (await codeOf(bob.address)) === RUNTIME_V2, "sponsor paid, and the account now runs RUNTIME_V2");
  // Once deployed, a deploy frame is refused.
  const again = await ask(sign({ ...unsigned, nonce: await nonceOf(bob.address) }, bob));
  check(again.status === 422 && /already deployed/.test(again.body.error ?? ""), `a deploy frame for a deployed account is refused (${again.body.error})`);
}

// The daily cap on sponsored fees.
{
  const fresh = sign(await sponsoredFor(alice), alice);
  const spent = await limits.sponsorSpentToday();
  check(spent > 0n, `today's counted sponsor spend is ${spent} wei (every co-sign above was counted)`);
  // Room for exactly this transaction: one wei less is refused, with the sentence the app shows.
  process.env.SPONSOR_DAILY_CAP_WEI = (spent + fresh.maxFee - 1n).toString();
  const over = await ask(fresh);
  check(over.status === 503 && over.body.code === "sponsor-cap" && over.body.error === "The sponsor is out for today. Try again tomorrow.", `over the daily cap the sponsor does not co-sign (${over.status}: ${over.body.error})`);
  check((await limits.sponsorSpentToday()) === spent, "a refused transaction is not counted");
  process.env.SPONSOR_DAILY_CAP_WEI = (spent + fresh.maxFee).toString();
  const within = await ask(fresh);
  check(within.status === 200 && /^0x[0-9a-f]{130}$/i.test(within.body.signature ?? ""), `within the cap it co-signs (${within.status}${within.body.error ? ": " + within.body.error : ""})`);
  check((await limits.sponsorSpentToday()) === spent + fresh.maxFee, "and the spend is counted");
  const repeat = await ask(fresh);
  check(repeat.status === 200 && (await limits.sponsorSpentToday()) === spent + fresh.maxFee, "asking again about the same transaction is allowed and not counted twice");
  const other = await ask(sign(await sponsoredFor(bob), bob));
  check(other.status === 503 && other.body.code === "sponsor-cap", `a different transaction at the cap is not co-signed (${other.status})`);
  delete process.env.SPONSOR_DAILY_CAP_WEI;
}

// ---- 5. /api/recovery and /api/push (Vercel Blob) ---------------------------------------------------------------------
const blobProbe = await list({ prefix: "recovery/api-check-nothing", limit: 1 }).then(() => true, () => false);
if (!blobProbe) note("Vercel Blob is not reachable here (BLOB_READ_WRITE_TOKEN): recovery and push check the auth decision only");
const cleanup: string[] = [];
const auth = (who: { signer: LeanSphincs; pk: Hex }, message: string) => ({ pk: who.pk, signature: signDigest(who.signer, hashMessage(message)) });
const sha = () => toHex(randomBytes(32));
const recordFor = (who: { address: Address }): RecoveryRecord => ({ v: 2, account: who.address, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: sha() });

for (const [label, who] of [["deployed v2 account", alice], ["undeployed v2 account", carol]] as const) {
  const id = sha();
  const record = recordFor(who);
  const ts = Date.now();
  const message = recoveryMessage(id, record, ts);
  if (blobProbe) {
    cleanup.push(`recovery/${id}.json`);
    const put = await send(recoveryPut, "PUT", { id, record, ts, auth: auth(who, message) });
    check(put.status === 200, `recovery PUT with the ${label}'s key (${put.status}${put.body.error ? ": " + put.body.error : ""})`);
    const got = await send(recoveryGet, "GET", undefined, `http://localhost/api/recovery?id=${id}`);
    check(got.status === 200 && JSON.stringify(got.body.records) === JSON.stringify([record]), "recovery GET returns the record");
    if (who === alice) {
      // A second account saves under the same passkey: both records come back, and each stays its own account's to change.
      const other = recordFor(carol);
      const otherTs = Date.now();
      const added = await send(recoveryPut, "PUT", { id, record: other, ts: otherTs, auth: auth(carol, recoveryMessage(id, other, otherTs)) });
      check(added.status === 200, `a second account adds its record under the same passkey (${added.status}${added.body.error ? ": " + added.body.error : ""})`);
      const both = await send(recoveryGet, "GET", undefined, `http://localhost/api/recovery?id=${id}`);
      check(both.status === 200 && both.body.records?.length === 2, "recovery GET returns both accounts' records");
      const forged = { ...other, account: alice.address };
      const replaced = await send(recoveryPut, "PUT", { id, record: forged, ts: otherTs, auth: auth(carol, recoveryMessage(id, forged, otherTs)) });
      check(replaced.status === 401, `another account's key cannot replace this account's record (${replaced.status})`);
    }
    const wrong = await send(recoveryPut, "PUT", { id: sha(), record, ts, auth: auth(bob, message) });
    check(wrong.status === 401, `recovery PUT signed by another key is refused (${wrong.status}: ${wrong.body.error})`);
    const swapped = await send(recoveryPut, "PUT", { id: sha(), record, ts, auth: { pk: bob.pk, signature: auth(bob, message).signature } });
    check(swapped.status === 401, "recovery PUT with another account's pk and signature is refused");
    const staleTs = Date.now() - 10 * 60_000;
    const stale = await send(recoveryPut, "PUT", { id: sha(), record, ts: staleTs, auth: auth(who, recoveryMessage(id, record, staleTs)) });
    check(stale.status === 400 && /timestamp/.test(stale.body.error), `recovery PUT with a stale timestamp is refused (${stale.status})`);
    const tampered = await send(recoveryPut, "PUT", { id: sha(), record: { ...record, ct: toHex(randomBytes(48)) }, ts, auth: auth(who, message) });
    check(tampered.status === 401, "recovery PUT with a record other than the signed one is refused");
    const bare = await send(recoveryPut, "PUT", { id: sha(), record, ts, signature: "0x" });
    check(bare.status === 400, "recovery PUT in the old `signature` shape is refused");
  } else {
    check((await accountSigned(who.address, message, auth(who, message))).ok, `recovery auth accepts the ${label}'s key`);
    check(!(await accountSigned(who.address, message, auth(bob, message))).ok, "recovery auth refuses another key");
  }
}

{
  const record: PushRecord = {
    v: 1,
    account: alice.address,
    subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/qrypt-api-check-${randomBytes(6).toString("hex")}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } },
  };
  const ts = Date.now();
  const message = pushMessage(record, ts);
  if (blobProbe) {
    const path = pushPath(record.account, record.subscription.endpoint);
    cleanup.push(path);
    const wrong = await post(pushRoute, { record, ts, auth: auth(bob, message) });
    check(wrong.status === 401, `push refuses another key (${wrong.status}: ${wrong.body.error})`);
    check((await get(path, { access: "private", useCache: false }).catch(() => null)) === null, "nothing was stored for the refused request");
    const stale = await post(pushRoute, { record, ts: ts - 10 * 60_000, auth: auth(alice, pushMessage(record, ts - 10 * 60_000)) });
    check(stale.status === 400, "push refuses a stale timestamp");
    const accepted = await post(pushRoute, { record, ts, auth: auth(alice, message) });
    check(accepted.status === 200, `push accepts the account's key (${accepted.status}${accepted.body.error ? ": " + accepted.body.error : ""})`);
    const stored = await get(path, { access: "private", useCache: false });
    check(stored?.statusCode === 200, "the subscription was stored");
  } else {
    check((await accountSigned(alice.address, message, auth(alice, message))).ok, "push auth accepts the account's key");
    check(!(await accountSigned(alice.address, message, auth(bob, message))).ok, "push auth refuses another key");
  }
}
for (const path of cleanup) await del(path).catch(() => undefined);
await limits.clearLimits().catch(() => undefined);

console.log(failed ? `FAIL ${failed} check(s)` : "PASS");
process.exit(failed ? 1 : 0);
