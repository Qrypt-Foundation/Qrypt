// Qrypt's serverless API without a browser. The route handlers run in-process (plain `Request -> Response` functions).
//
//   pnpm check:api
//
// Always (offline): the account-auth decision for account v3, the relay's allowlist on canned input, the sponsor's fee cap
// against what the wallet builds, the abuse limits' bookkeeping (per-nonce keying, the per-account share, parallel requests
// against the cap, the station's window and release), the station's off switch, and the recovery record checks.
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
import { SPONSOR_MAX_FEE_WEI } from "../packages/protocol/src/hegota-account/sponsor.ts";
import { TIP_WEI, buildSweepV3, buildV3, erc20TransferCall, repayUsdc, rotationCallsV3, type BuildV3Params, type CallV3 } from "../packages/protocol/src/hegota-account/tx-v3.ts";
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
const { PUT: recoveryPut, GET: recoveryGet, admit, cleanRecord, MAX_RECORDS } = await import("../app/api/recovery.ts");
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
  check(
    limits.onboardLimit() === 5 && limits.sponsorCapWei() === 5n * 10n ** 16n && limits.sponsorShareWei() === 5n * 10n ** 15n,
    "default limits: 5 new wallets per network a day, 0.05 ETH of sponsor exposure a day, 0.005 ETH of it per account",
  );
  check(info.body.maxFeeWei === SPONSOR_MAX_FEE_WEI.toString() && info.body.station?.enabled === false, "GET /api/sponsor reports the per-transaction fee cap and the station off by default");
  {
    // The per-transaction cap must leave room for what the wallet builds: a rotation and a three-asset sweep at the wallet's price.
    const walletFees = { maxFeePerGas: 2n * 7n + TIP_WEI, priorityFeePerGas: TIP_WEI };
    const rotation = buildV3({ chainId: cfg.chainId, account: alice.address, publicKey: alice.pk, nonce: 1n, fees: walletFees, payment: { kind: "sponsor", ...terms }, ...rotationCallsV3(bob.pk) }).tx;
    const sweep = buildSweepV3({ chainId: cfg.chainId, account: alice.address, publicKey: alice.pk, nonce: 1n, fees: walletFees, payment: { kind: "sponsor", ...terms } }, DEAD, {
      eth: 10n ** 15n,
      tokens: [{ token: cfg.usdc, amount: 50_000_000n }, { token: DEAD, amount: 1n }],
    }).tx;
    check(rotation.maxFee * 3n < SPONSOR_MAX_FEE_WEI && sweep.maxFee * 3n < SPONSOR_MAX_FEE_WEI, `the sponsor's fee cap (${SPONSOR_MAX_FEE_WEI} wei) is over 3x a rotation (${rotation.maxFee}) and a sweep (${sweep.maxFee})`);
  }

  const env = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };
  const acct = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
  const unit = 10n ** 13n;
  await limits.clearLimits();
  {
    const a = acct(1);
    const r1 = await limits.reserveSponsored(a, 7n, 3n * unit);
    const r2 = await limits.reserveSponsored(a, 7n, 2n * unit);
    const r3 = await limits.reserveSponsored(a, 7n, 3n * unit);
    check(r1.ok && r2.ok && r3.ok && (await limits.sponsorSpentToday()) === 3n * unit, "co-signing one account's nonce again (lower or equal fee) adds nothing to the day's exposure");
    await limits.reserveSponsored(a, 7n, 4n * unit);
    check((await limits.sponsorSpentToday()) === 4n * unit, "a higher fee at the same nonce counts once, at the highest");
    await limits.reserveSponsored(a, 8n, unit);
    check((await limits.sponsorSpentToday()) === 5n * unit, "the next nonce adds");
  }
  await limits.clearLimits();
  {
    env({ SPONSOR_DAILY_CAP_WEI: (100n * unit).toString(), SPONSOR_ACCOUNT_DAILY_WEI: (3n * unit).toString() });
    const a = acct(2);
    const ok = [await limits.reserveSponsored(a, 1n, unit), await limits.reserveSponsored(a, 2n, unit), await limits.reserveSponsored(a, 3n, unit)];
    const over = await limits.reserveSponsored(a, 4n, unit);
    const other = await limits.reserveSponsored(acct(3), 1n, unit);
    check(ok.every((r) => r.ok) && !over.ok && over.code === "sponsor-account-limit" && other.ok, "one account's share of the day ends at SPONSOR_ACCOUNT_DAILY_WEI; other accounts go on");
    const again = await limits.reserveSponsored(a, 3n, unit);
    check(again.ok, "past its share, an account may still ask again at a nonce already counted");
  }
  await limits.clearLimits();
  {
    env({ SPONSOR_DAILY_CAP_WEI: (5n * unit).toString(), SPONSOR_ACCOUNT_DAILY_WEI: (5n * unit).toString() });
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => limits.reserveSponsored(acct(100 + i), 1n, unit)));
    const passed = results.filter((r) => r.ok).length;
    const spent = await limits.sponsorSpentToday();
    // Blob listings lag, so a burst can overshoot by a record or two (documented in _limits.ts); every pass is counted.
    check(passed >= 5 && passed <= 7 && spent === BigInt(passed) * unit && results.every((r) => r.ok || r.code === "sponsor-cap"), `12 parallel co-signatures against a cap of 5: ${passed} pass (at most 2 over), the rest withdraw their records (${spent / unit} counted)`);
    const late = await limits.reserveSponsored(acct(200), 1n, BigInt(6 - passed) * unit);
    check(!late.ok && late.code === "sponsor-cap", "a co-signature over the daily cap is refused");
  }
  await limits.clearLimits();
  {
    env({ SPONSOR_DAILY_CAP_WEI: undefined, SPONSOR_ACCOUNT_DAILY_WEI: undefined });
    const a = acct(4);
    const t0 = Date.UTC(2026, 11, 19, 23, 58);
    const first = await limits.reserveTopUp(a, 10n ** 14n, t0);
    check(first.ok && (await limits.toppedUpRecently(a, t0 + 1000)), "a top-up is remembered");
    const second = await limits.reserveTopUp(a, 10n ** 14n, t0 + 5 * 60_000);
    check(!second.ok && second.code === "station-recent", "a second top-up within the window is refused, across UTC midnight too");
    check(!(await limits.toppedUpRecently(a, t0 + limits.STATION_WINDOW_MS + 1)), "and allowed once the window has passed");
    if (first.ok) await first.release();
    check(!(await limits.toppedUpRecently(a, t0 + 1000)), "a top-up whose send failed is released and does not block a retry");
    const b = acct(5);
    const both = await Promise.all([limits.reserveTopUp(b, 10n ** 14n, t0), limits.reserveTopUp(b, 10n ** 14n, t0 + 1)]);
    check(both.filter((r) => r.ok).length === 1, "two parallel top-ups for one account: one goes through");
    await limits.clearLimits();
    const c = acct(6);
    await limits.reserveSponsored(c, 1n, 10n ** 14n);
    await limits.reserveTopUp(c, 2n * 10n ** 14n);
    check((await limits.sponsorSpentToday()) === 3n * 10n ** 14n, "top-ups and co-signatures count against the same daily cap");
  }
  await limits.clearLimits();
  {
    env({ STATION_ENABLED: undefined });
    const off = await post(stationRoute, { account: alice.address });
    check(off.status === 503 && off.body.code === "station-off", `the gas station is off unless STATION_ENABLED (${off.status}: ${off.body.error})`);
  }
  {
    const r = (account: Address) => ({ v: 2 as const, account, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: toHex(randomBytes(32)) });
    check(cleanRecord(r(alice.address)) !== null, "recovery: a record of the passkey-sealed entropy's sizes is accepted");
    check(
      cleanRecord({ ...r(alice.address), ct: toHex(randomBytes(4096)) }) === null && cleanRecord({ ...r(alice.address), iv: toHex(randomBytes(16)) }) === null && cleanRecord({ ...r(alice.address), v: 1 }) === null,
      "recovery: an oversized or malformed record is refused",
    );
    check(!("extra" in (cleanRecord({ ...r(alice.address), extra: "x".repeat(10_000) }) ?? {})), "recovery: only the record's own fields are stored");
    check(admit([], alice.address, null).ok, "recovery: the first account under a passkey needs only its own key");
    check(admit([alice.address], alice.address, null).ok, "recovery: an account replaces its own record");
    const stranger = admit([alice.address], bob.address, null);
    check(!stranger.ok && stranger.status === 403, "recovery: another account cannot join a passkey's records on its own key");
    check(admit([alice.address], bob.address, alice.address).ok, "recovery: it joins with a co-signature from an account already recorded");
    const full = Array.from({ length: MAX_RECORDS }, (_, i) => acct(300 + i) as Address);
    const capped = admit(full, bob.address, full[0]);
    check(!capped.ok && capped.status === 409 && admit(full, full[3], null).ok, `recovery: at most ${MAX_RECORDS} accounts per passkey, and each may still replace its own`);
  }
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
  {
    const was = process.env.STATION_ENABLED;
    process.env.STATION_ENABLED = "0";
    check((await post(stationRoute, { account: "0x1234" })).status === 503, "station answers 503 station-off when disabled");
    process.env.STATION_ENABLED = "1";
    check((await post(stationRoute, { account: "0x1234" })).status === 400, "station refuses a malformed account when enabled");
    if (was === undefined) delete process.env.STATION_ENABLED;
    else process.env.STATION_ENABLED = was;
  }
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
  await refusal("a maximum fee over the per-transaction cap", sponsoredBy(alice, { nonce, fees: { maxFeePerGas: 10n ** 12n, priorityFeePerGas: 1n } }), /maximum fee/);
  {
    const unsigned = buildV3({ chainId: cfg.chainId, account: alice.address, publicKey: alice.pk, nonce, calls: pay(), fees, payment: { kind: "sponsor", ...terms } }).tx;
    const starved = { ...unsigned, frames: unsigned.frames.map((f, i) => (i === 4 ? { ...f, execution: 1n, state: 0n } : f)) };
    await refusal("a repay frame starved of gas", signHegota(starved, alice.signer), /less gas/);
  }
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
  process.env.STATION_ENABLED = "1";
  const station = await post(stationRoute, { account: alice.address });
  check(station.status === 200 && typeof station.body.sent === "boolean", `station: ${station.body.sent ? "topped up " + station.body.amount + " wei in " + station.body.hash : "no top-up: " + station.body.reason}`);
  const twice = await post(stationRoute, { account: alice.address });
  check(twice.status === 200 && twice.body.sent === false, `station sends nothing twice in one window (${twice.body.reason})`);
  delete process.env.STATION_ENABLED;
  {
    const fresh = sponsoredBy(alice, { nonce: await nonceOf(alice.address) });
    const spent = await limits.sponsorSpentToday();
    process.env.SPONSOR_DAILY_CAP_WEI = (spent + fresh.maxFee - 1n).toString();
    process.env.SPONSOR_ACCOUNT_DAILY_WEI = (10n ** 18n).toString();
    const capped = await ask(fresh);
    check(capped.status === 503 && capped.body.code === "sponsor-cap", `over the daily cap the sponsor does not co-sign (${capped.status}: ${capped.body.error})`);
    delete process.env.SPONSOR_DAILY_CAP_WEI;
    process.env.SPONSOR_ACCOUNT_DAILY_WEI = (spent + fresh.maxFee - 1n).toString();
    const share = await ask(fresh);
    check(share.status === 429 && share.body.code === "sponsor-account-limit", `over its share of the day an account is not co-signed (${share.status}: ${share.body.error})`);
    delete process.env.SPONSOR_ACCOUNT_DAILY_WEI;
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
    const bobRecord: RecoveryRecord = { ...record, account: bob.address };
    const bobMessage = recoveryMessage(id, bobRecord, ts);
    const joinAlone = await send(recoveryPut, "PUT", { id, record: bobRecord, ts, auth: authFor(bob, bobMessage) });
    check(joinAlone.status === 403, `recovery PUT of a new account under a passkey that recovers another needs a member's signature (${joinAlone.status})`);
    const forged = await send(recoveryPut, "PUT", { id, record: bobRecord, ts, auth: authFor(bob, bobMessage), member: { account: alice.address, auth: authFor(bob, bobMessage) } });
    check(forged.status === 401, `recovery PUT with a member signature by the wrong key is refused (${forged.status})`);
    const joined = await send(recoveryPut, "PUT", { id, record: bobRecord, ts, auth: authFor(bob, bobMessage), member: { account: alice.address, auth: authFor(alice, bobMessage) } });
    check(joined.status === 200 && (await send(recoveryGet, "GET", undefined, `http://localhost/api/recovery?id=${id}`)).body.records?.length === 2, `with alice's co-signature bob joins (${joined.status})`);
    const huge = await send(recoveryPut, "PUT", { id, record: { ...record, ct: toHex(randomBytes(4096)) }, ts, auth: authFor(alice, message) });
    check(huge.status === 400, `recovery PUT of an oversized record is refused (${huge.status})`);
    const pushTs = Date.now();
    const accepted = await post(pushRoute, { record: push, ts: pushTs, auth: authFor(alice, pushMessage(push, pushTs)) });
    check(accepted.status === 200, `push accepts the account's key (${accepted.status})`);
    const path = pushPath(push.account, push.subscription.endpoint);
    check((await get(path, { access: "private", useCache: false }))?.statusCode === 200, "the subscription was stored");
    for (const p of [`recovery/${id}/${alice.address.toLowerCase()}.json`, `recovery/${id}/${bob.address.toLowerCase()}.json`, path]) await del(p).catch(() => undefined);
  }
  await limits.clearLimits().catch(() => undefined);
}

console.log(failed ? `FAIL ${failed} check(s)` : skip ? "PASS offline checks only; the live API checks did not run" : "PASS");
process.exit(failed ? 1 : 0);
