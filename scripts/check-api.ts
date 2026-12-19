// Qrypt's serverless API without a browser. The route handlers run in-process (plain `Request -> Response` functions).
//
//   pnpm check:api
//
// Always (offline): the account-auth decision for account v3, the relay's allowlist on canned input, the request checks
// of /api/onboard, /api/sponsor and /api/station that need no chain, and the abuse limits' bookkeeping.
// Live, when the API's deployment (app/api/_chain.ts) is a network with v3 accounts and its RPC answers: onboarding
// (deploy + 100 USDC, idempotent, the per-IP limit), sponsor refusals, a sponsored payment that lands with the sponsor as
// payer and the repay paid, the gas station, the daily cap, and recovery and push with leanSPHINCS auth. SPONSOR_KEY and
// ONBOARD_KEY come from the devnet keys under .qpay/ and are never printed; fresh leanSPHINCS seeds go to
// .qpay/hegota-api-check/<time>/ (disposable). Limits count under a throwaway LIMITS_PREFIX that is deleted at the end.
// The reference-client counterpart of the live part is `pnpm test:hegota:client:devnet1` (spikes/hegota-client/devnet1).
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { del, get, list } from "@vercel/blob";
import { encodeFunctionResult, toHex, type Address, type Hex } from "viem";
import { encodeHegota, fillSecpProof, hegotaHashes, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { authMessage40, authorizeAccount } from "../packages/protocol/src/hegota-account/server.ts";
import { buildV3, erc20TransferCall, repayUsdc, type BuildV3Params, type CallV3 } from "../packages/protocol/src/hegota-account/tx-v3.ts";
import { ACCOUNT_V3_ABI, LEANSPHINCS_VERIFIER, RUNTIME_V3, identityV3 } from "../packages/protocol/src/hegota-account/v3.ts";
import { signHegota } from "../packages/protocol/src/hegota-sign.ts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { pushMessage, pushPath, type PushRecord } from "../app/src/lib/push-format.ts";

/** Hegotá devnet-0 runs 36-byte leanSPHINCS keys, so no v3 account can exist there. */
const DEVNET0 = 705632405n;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.LIMITS_PREFIX = `limits-check/${Date.now()}`; // never count against the real limits

const { GET: sponsorInfo, POST: sponsorRoute } = await import("../app/api/sponsor.ts");
const { POST: stationRoute } = await import("../app/api/station.ts");
const { POST: onboardRoute } = await import("../app/api/onboard.ts");
const { POST: relayRoute, allowed } = await import("../app/api/hegota.ts");
const { PUT: recoveryPut, GET: recoveryGet } = await import("../app/api/recovery.ts");
const { POST: pushRoute } = await import("../app/api/push.ts");
const limits = await import("../app/api/_limits.ts");
const { chain: cfg } = await import("../app/api/_chain.ts");

let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const note = (msg: string) => console.log(`     ${msg}`);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (r: Request) => Promise<Response> | Response;
const send = async (handler: Handler, method: string, body?: unknown, url = "http://localhost/api", headers: Record<string, string> = {}) => {
  const res = await handler(new Request(url, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as Json };
};
const post = (handler: Handler, body: unknown) => send(handler, "POST", body);

const dir = `.qpay/hegota-api-check/${Date.now()}`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const newKey = (name: string) => {
  const seed = randomBytes(SEED_LEN);
  writeFileSync(`${dir}/${name}`, seed, { mode: 0o600 });
  const signer = new LeanSphincs(seed);
  const pk = toHex(signer.publicKey);
  return { signer, pk, address: identityV3(pk).address };
};
type Key = ReturnType<typeof newKey>;
const alice = newKey("alice");
const bob = newKey("bob");
const signerReturn = (pk: Hex) => encodeFunctionResult({ abi: ACCOUNT_V3_ABI, functionName: "signer", result: [LEANSPHINCS_VERIFIER, pk] });
const authFor = (who: Key, message: string) => ({ pk: who.pk, signature: signDigest(who.signer, authMessage40(message)) });

// ---- Offline ------------------------------------------------------------------------------------------------------------
{
  const message = "hello";
  const decide = (by: Key, code: Hex, signer: Hex | null) =>
    authorizeAccount({ account: alice.address, code, signer, pk: by.pk, message: authMessage40(message), signature: authFor(by, message).signature }).ok;
  check(decide(alice, RUNTIME_V3, signerReturn(alice.pk)), "auth: v3 account, key matches signer()");
  check(!decide(alice, RUNTIME_V3, signerReturn(bob.pk)), "auth: a v3 account rotated to another key refuses the old key");
  check(!decide(bob, RUNTIME_V3, signerReturn(alice.pk)), "auth: another key cannot sign for the account");
  check(decide(alice, "0x", null), "auth: undeployed v3 account, its address commits to the key");
  check(!decide(bob, "0x", null), "auth: undeployed v3 account refuses another key");
  check(!decide(alice, "0x6001600055", null), "auth: unknown account code is refused");
}
check(allowed("eth_sendTransaction", [{}]) === null, "relay refuses eth_sendTransaction");
check(allowed("eth_sendRawTransaction", ["0x02f8"]) === null, "relay refuses a type-2 raw transaction");
check(allowed("eth_getBlockByNumber", ["latest", true]) === null, "relay refuses full-transaction blocks");
check(allowed("eth_getLogs", [{ fromBlock: "0x1", toBlock: "0x1000", address: cfg.usdc }]) === null, "relay caps the eth_getLogs block range");
check(allowed("eth_getLogs", [{ fromBlock: "0x1", toBlock: "0x10" }]) === null, "relay refuses an unfiltered eth_getLogs");
check(allowed("eth_call", [{ to: cfg.usdc, data: "0x" }, "latest", {}]) === null, "relay refuses eth_call state overrides");
const fees = { maxFeePerGas: 100_000_000n, priorityFeePerGas: 50_000_000n };
const terms = { sponsor: cfg.sponsor, usdc: cfg.usdc, usdcPerEth: cfg.usdcPerEth };
const DEAD: Address = "0x000000000000000000000000000000000000dEaD";
const pay = (amount = 1_000_000n): CallV3[] => [erc20TransferCall(cfg.usdc, DEAD, amount)];
const sponsoredBy = (who: Key, over: Partial<BuildV3Params> = {}) =>
  signHegota(buildV3({ chainId: cfg.chainId, account: who.address, publicKey: who.pk, nonce: 1n, calls: pay(), fees, payment: { kind: "sponsor", ...terms }, ...over }).tx, who.signer);
{
  const tx = sponsoredBy(alice);
  check(allowed("eth_sendRawTransaction", [encodeHegota(tx)]) !== null, `relay forwards a sponsored v3 transaction (${tx.frames.length} frames, ${encodeHegota(tx).length / 2 - 1} bytes)`);
  check(allowed("eth_sendRawTransaction", [encodeHegota({ ...tx, chainId: cfg.chainId + 1n })]) === null, "relay refuses another chain");
  const info = await send(sponsorInfo, "GET");
  check(info.status === 200 && info.body.sponsor === cfg.sponsor && info.body.usdcPerEth === cfg.usdcPerEth.toString() && !!info.body.station?.topUpWei, `GET /api/sponsor -> sponsor ${info.body.sponsor}, station top-up ${info.body.station?.topUpWei} wei below ${info.body.station?.belowWei}`);
  check(limits.onboardLimit() === 5 && limits.sponsorCapWei() === 5n * 10n ** 16n, "default limits: 5 new wallets per network a day, 0.05 ETH of sponsored fees a day");
  await limits.recordTopUp(alice.address, 10n ** 15n);
  check(await limits.toppedUpRecently(alice.address), "a top-up is remembered for its window");
  check((await limits.sponsorSpentToday()) === 10n ** 15n, "and counts against the sponsor's daily cap");
  await limits.clearLimits();
}

// ---- Live -----------------------------------------------------------------------------------------------------------------
const reachable = await post(relayRoute, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }).then((r) => r.body.result as Hex | undefined, () => undefined);
const skip =
  cfg.chainId === DEVNET0
    ? "the API's deployment is Hegotá devnet-0 (app/api/_chain.ts), where no v3 account can exist; point it at the devnet-1 deployment"
    : reachable === undefined || BigInt(reachable) !== cfg.chainId
      ? `the RPC ${cfg.rpc} did not answer with chain ${cfg.chainId}`
      : undefined;
if (skip) {
  console.log(`SKIP live checks: ${skip}. The reference client runs the same shapes: pnpm test:hegota:client:devnet1`);
} else {
  const { eoa, waitReceipt } = await import("./lib/hegota-live.ts");
  process.env.SPONSOR_KEY ??= eoa("sponsor").key;
  process.env.ONBOARD_KEY ??= eoa("onboard").key;
  const relay = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
    const r = await post(relayRoute, { jsonrpc: "2.0", id: 1, method, params });
    if (r.body.error) throw Error(`${method}: ${r.body.error.message}`);
    return r.body.result as T;
  };
  const usdcOf = async (a: Address) => BigInt(await relay("eth_call", { to: cfg.usdc, data: "0x70a08231" + a.slice(2).padStart(64, "0") }, "latest"));
  const nonceOf = async (a: Address) => BigInt(await relay("eth_getTransactionCount", a, "latest"));
  const network = (ip: string) => ({ "x-forwarded-for": `${ip}, 10.0.0.1` });
  check((await post(onboardRoute, { pk: "0x" + "11".repeat(36) })).status === 400, "onboard refuses a 36-byte (devnet-0) key");
  check((await post(stationRoute, { account: "0x1234" })).status === 400, "station refuses a malformed account");
  check((await post(sponsorRoute, { tx: "0x1234" })).status === 400, "sponsor refuses a malformed transaction");

  process.env.ONBOARD_IP_LIMIT = "1";
  const first = await send(onboardRoute, "POST", { pk: alice.pk }, "http://localhost/api", network("203.0.113.7"));
  check(first.status === 200 && first.body.created === true && first.body.account === alice.address, `onboard deployed ${alice.address}`);
  check((await relay("eth_getCode", alice.address, "latest")) === RUNTIME_V3, "the onboarded account runs RUNTIME_V3");
  check((await usdcOf(alice.address)) === 100_000_000n, "and holds 100 test USDC");
  const again = await send(onboardRoute, "POST", { pk: alice.pk }, "http://localhost/api", network("203.0.113.7"));
  check(again.status === 200 && again.body.created === false, "onboard is idempotent and does not count against the limit");
  const over = await send(onboardRoute, "POST", { pk: bob.pk }, "http://localhost/api", network("203.0.113.7"));
  check(over.status === 429 && over.body.code === "onboard-limit", `a second new wallet from the same network is refused (${over.status}: ${over.body.error})`);
  delete process.env.ONBOARD_IP_LIMIT;

  const ask = (tx: HegotaTx) => post(sponsorRoute, { tx: encodeHegota(tx) });
  const refusal = async (what: string, tx: HegotaTx, pattern: RegExp, status = 422) => {
    const r = await ask(tx);
    check(r.status === status && pattern.test(r.body.error ?? ""), `sponsor refuses ${what} (${r.status}: ${r.body.error})`);
  };
  const nonce = await nonceOf(alice.address);
  const good = sponsoredBy(alice, { nonce });
  await refusal("a stale nonce", sponsoredBy(alice, { nonce: nonce + 2n }), /stale nonce/, 409);
  await refusal("another key's signature", signHegota(buildV3({ chainId: cfg.chainId, account: alice.address, publicKey: bob.pk, nonce, calls: pay(), fees, payment: { kind: "sponsor", ...terms } }).tx, bob.signer), /current key/);
  await refusal("an undeployed account", sponsoredBy(bob, { nonce: 0n }), /not a Qrypt v3 account/);
  const ok = await ask(good);
  check(ok.status === 200 && /^0x[0-9a-f]{130}$/i.test(ok.body.signature ?? ""), `sponsor co-signs (${ok.status}${ok.body.error ? ": " + ok.body.error : ""})`);
  if (ok.status === 200) {
    const final = fillSecpProof(good, cfg.sponsor, ok.body.signature as Hex);
    const { txHash } = hegotaHashes(final);
    let sent: Hex | undefined;
    try {
      sent = await relay("eth_sendRawTransaction", encodeHegota(final));
    } catch (err) {
      note(`the pool refused the sponsored pay frame: ${(err as Error).message}. Use the gas station.`);
    }
    if (sent) {
      check(sent === txHash, `relay accepted ${txHash}`);
      const receipt = await waitReceipt(txHash, 420_000);
      check(receipt.frameReceipts?.length === final.frames.length && receipt.frameReceipts.every((f) => f.status === "0x1"), `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
      check(receipt.payer?.toLowerCase() === cfg.sponsor.toLowerCase(), "the sponsor is the payer");
      const repay = BigInt(`0x${final.frames[4].data.slice(-64)}`);
      check(repay >= repayUsdc(final.maxFee, cfg.usdcPerEth) && (await usdcOf(alice.address)) === 99_000_000n - repay, `the account paid the repay (${Number(repay) / 1e6} USDC) plus the 1 USDC it sent`);
    }
  }
  const station = await post(stationRoute, { account: alice.address });
  check(station.status === 200 && typeof station.body.sent === "boolean", `station: ${station.body.sent ? "topped up " + station.body.amount + " wei in " + station.body.hash : "no top-up: " + station.body.reason}`);
  const twice = await post(stationRoute, { account: alice.address });
  check(twice.status === 200 && twice.body.sent === false, `station sends nothing twice in one window (${twice.body.reason})`);
  {
    const fresh = sponsoredBy(alice, { nonce: await nonceOf(alice.address) });
    const spent = await limits.sponsorSpentToday();
    process.env.SPONSOR_DAILY_CAP_WEI = (spent + fresh.maxFee - 1n).toString();
    const capped = await ask(fresh);
    check(capped.status === 503 && capped.body.code === "sponsor-cap", `over the daily cap the sponsor does not co-sign (${capped.status}: ${capped.body.error})`);
    delete process.env.SPONSOR_DAILY_CAP_WEI;
  }

  const blob = await list({ prefix: "recovery/api-check-nothing", limit: 1 }).then(() => true, () => false);
  const record: RecoveryRecord = { v: 2, account: alice.address, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: toHex(randomBytes(32)) };
  const id = toHex(randomBytes(32));
  const ts = Date.now();
  const message = recoveryMessage(id, record, ts);
  const push: PushRecord = { v: 1, account: alice.address, subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/qrypt-api-check-${randomBytes(6).toString("hex")}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } } };
  if (!blob) {
    note("Vercel Blob is not reachable here (BLOB_READ_WRITE_TOKEN): recovery and push check the auth decision only");
    const { accountSigned } = await import("../app/api/_account-auth.ts");
    check((await accountSigned(alice.address, message, authFor(alice, message))).ok, "recovery auth accepts the account's key");
    check(!(await accountSigned(alice.address, message, authFor(bob, message))).ok, "recovery auth refuses another key");
  } else {
    const put = await send(recoveryPut, "PUT", { id, record, ts, auth: authFor(alice, message) });
    check(put.status === 200, `recovery PUT with the account's key (${put.status}${put.body.error ? ": " + put.body.error : ""})`);
    const got = await send(recoveryGet, "GET", undefined, `http://localhost/api/recovery?id=${id}`);
    check(got.status === 200 && got.body.records?.length === 1, "recovery GET returns the record");
    const wrong = await send(recoveryPut, "PUT", { id: toHex(randomBytes(32)), record, ts, auth: authFor(bob, message) });
    check(wrong.status === 401, `recovery PUT signed by another key is refused (${wrong.status})`);
    const pushTs = Date.now();
    const accepted = await post(pushRoute, { record: push, ts: pushTs, auth: authFor(alice, pushMessage(push, pushTs)) });
    check(accepted.status === 200, `push accepts the account's key (${accepted.status})`);
    const path = pushPath(push.account, push.subscription.endpoint);
    check((await get(path, { access: "private", useCache: false }))?.statusCode === 200, "the subscription was stored");
    for (const p of [`recovery/${id}.json`, path]) await del(p).catch(() => undefined);
  }
  await limits.clearLimits().catch(() => undefined);
}

console.log(failed ? `FAIL ${failed} check(s)` : "PASS");
process.exit(failed ? 1 : 0);
