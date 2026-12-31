// Qrypt's serverless API without a browser. The route handlers run in-process (plain `Request -> Response` functions).
//
//   pnpm check:api
//
// First scripts/check-api-offline.ts, against a stub node and a stub Blob store: no network and no keys. It runs on the API as
// Vercel's build bundles it (app/scripts/bundle-api.mjs), but in chunks that share their state, which the suite reaches into.
// Then live, when the API's deployment (app/api/_chain.ts) is a network with v3 accounts and its RPC answers: onboarding
// (deploy + 100 USDC, idempotent, the per-IP limit), a payment that the gas station funds, that the account pays for and
// that repays the sponsor, the refusals, the daily cap, and recovery and push with leanSPHINCS auth. SPONSOR_KEY and
// ONBOARD_KEY come from the devnet keys under .qpay/ and are never printed; fresh leanSPHINCS seeds go to
// .qpay/hegota-api-check/<time>/ (disposable). Limits count under a throwaway LIMITS_PREFIX that is deleted at the end.
// Without a Blob store (BLOB_READ_WRITE_TOKEN), recovery and push are checked in memory and the store counts as skipped.
//
// The last line is PASS only when everything ran. It says SKIPPED for what did not, and FAIL when a check failed or, with
// QRYPT_REQUIRE_LIVE=1, when the live part was skipped.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { del, list } from "@vercel/blob";
import { toHex, type Address, type Hex } from "viem";
import { encodeHegota, type HegotaTx } from "../packages/protocol/src/hegota.ts";
import { authMessage40 } from "../packages/protocol/src/hegota-account/server.ts";
import { buildV3, erc20TransferCall, identityV3, RUNTIME_V3, TIP_WEI, type BuildV3Params } from "../packages/protocol/src/hegota-account/index.ts";
import { signHegota } from "../packages/protocol/src/hegota-sign.ts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { pushMessage, type PushRecord } from "../app/src/lib/push-format.ts";
import { bundle } from "../app/scripts/bundle-api.mjs";
import { call, checks } from "./lib/check.ts";

const bundled = realpathSync(mkdtempSync(join(tmpdir(), "qrypt-api-")));
await bundle(resolve("app"), readdirSync("app/api").map((f) => f.replace(/\.ts$/, "")), bundled, { splitting: true, external: ["@vercel/blob"] });
const offline = spawnSync(process.execPath, ["--enable-source-maps", "--import", "tsx", "--import", "./scripts/lib/api-stub/register.mjs", "scripts/check-api-offline.ts"], {
  stdio: "inherit",
  env: { ...process.env, API_BUNDLE: pathToFileURL(bundled).href },
});
rmSync(bundled, { recursive: true });
const { check, failed } = checks();
if (offline.status !== 0) check(false, "the offline checks above");

/** Hegotá devnet-0 runs 36-byte leanSPHINCS keys, so no v3 account can exist there. */
const DEVNET0 = 705632405n;
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.LIMITS_PREFIX = `limits-check/${Date.now()}`; // never count against the real limits
delete process.env.SPONSOR_MODE;

const sponsor = await import("../app/api/sponsor.ts");
const station = await import("../app/api/station.ts");
const onboard = await import("../app/api/onboard.ts");
const relayRoute = await import("../app/api/hegota.ts");
const recovery = await import("../app/api/recovery.ts");
const push = await import("../app/api/push.ts");
const { unsubscribe } = await import("../app/api/_push.ts");
const budget = await import("../app/api/_budget.ts");
const { chain } = await import("../app/api/_chain.ts");

const skipped: string[] = [];
const skip = (what: string, why: string) => {
  console.log(`SKIPPED ${what}: ${why}`);
  skipped.push(what);
};
const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

const relayed = (method: string, params: unknown[]) => call(relayRoute.POST, "POST", { jsonrpc: "2.0", id: 1, method, params });
const answered = await relayed("eth_chainId", []).then((r) => r.body.result as Hex | undefined, () => undefined);
if (chain.chainId === DEVNET0) skip("the live checks", "the API's deployment is Hegotá devnet-0 (app/api/_chain.ts), where no v3 account can exist; point it at the devnet-1 deployment");
else if (answered === undefined || BigInt(answered) !== chain.chainId) skip("the live checks", `the RPC ${chain.rpc} did not answer with chain ${chain.chainId}`);
else await live();

async function live() {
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
  const authFor = (who: Key, message: string) => ({ pk: who.pk, signature: signDigest(who.signer, authMessage40(message)) });

  const { eoa, waitReceipt } = await import("./lib/hegota-live.ts");
  process.env.SPONSOR_KEY ??= eoa("sponsor").key;
  process.env.ONBOARD_KEY ??= eoa("onboard").key;
  const relay = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
    const { body } = await relayed(method, params);
    if (body.error) throw Error(`${method}: ${body.error.message}`);
    return body.result as T;
  };
  const usdcOf = async (a: Address) => BigInt(await relay("eth_call", { to: chain.usdc, data: "0x70a08231" + a.slice(2).padStart(64, "0") }, "latest"));
  const ethOf = async (a: Address) => BigInt(await relay("eth_getBalance", a, "latest"));

  // Onboarding.
  process.env.ONBOARD_IP_LIMIT = "1";
  const join = (who: Key) => call(onboard.POST, "POST", { pk: who.pk }, { ip: "203.0.113.7" });
  const first = await join(alice);
  check(first.status === 200 && first.body.created === true && first.body.account === alice.address, `onboard deployed ${alice.address} (${first.status}${first.body.error ? ": " + first.body.error : ""})`);
  check((await relay("eth_getCode", alice.address, "latest")) === RUNTIME_V3 && (await usdcOf(alice.address)) === 100_000_000n, "the onboarded account runs RUNTIME_V3 and holds 100 test USDC");
  check((await join(alice)).body.created === false, "onboard is idempotent and does not count against the limit");
  const over = await join(bob);
  check(over.status === 429 && over.body.code === "onboard-limit", `a second new wallet from the same network is refused (${over.status}: ${over.body.error})`);
  delete process.env.ONBOARD_IP_LIMIT;

  // A payment through the gas station.
  const { body: terms } = await call(sponsor.GET, "GET");
  check(terms.mode === "station", `GET /api/sponsor: mode ${terms.mode}, top-up fee ${terms.topUpFeeWei} wei`);
  const build = async (over: Partial<BuildV3Params> = {}) => {
    const [nonce, balance, head] = await Promise.all([relay("eth_getTransactionCount", alice.address, "latest"), ethOf(alice.address), relay<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false)]);
    return buildV3({
      chainId: chain.chainId,
      account: alice.address,
      publicKey: alice.pk,
      nonce: BigInt(nonce),
      calls: [erc20TransferCall(chain.usdc, DEAD, 1_000_000n)],
      fees: { maxFeePerGas: 2n * BigInt(head.baseFeePerGas) + TIP_WEI, priorityFeePerGas: TIP_WEI },
      payment: { kind: "station", sponsor: chain.sponsor, usdc: chain.usdc, usdcPerEth: BigInt(terms.usdcPerEth), balance, topUpFeeWei: BigInt(terms.topUpFeeWei) },
      ...over,
    });
  };
  const ask = (tx: HegotaTx) => call(station.POST, "POST", { tx: encodeHegota(tx) });
  const refusal = async (what: string, tx: HegotaTx, status: number, code?: string) => {
    const r = await ask(tx);
    check(r.status === status && r.body.code === code, `station refuses ${what} (${r.status}${r.body.code ? " " + r.body.code : ""}: ${r.body.error})`);
  };
  const built = await build();
  const good = signHegota(built.tx, alice.signer);
  await refusal("a stale nonce", signHegota((await build({ nonce: built.tx.nonce + 2n })).tx, alice.signer), 409, "stale");
  await refusal("another key's signature", signHegota((await build({ publicKey: bob.pk })).tx, bob.signer), 422);
  await refusal("an unsigned transaction", built.tx, 422);
  process.env.SPONSOR_DAILY_CAP_WEI = (await budget.spentToday()).toString();
  // The shares are tenths of the cap, and are looked at first.
  process.env.SPONSOR_ACCOUNT_DAILY_WEI = process.env.SPONSOR_IP_DAILY_WEI = (10n ** 18n).toString();
  await refusal("over the daily cap", good, 503, "sponsor-cap");
  budget.forget(); // the station repeats a refusal of the same bytes for half a minute
  delete process.env.SPONSOR_DAILY_CAP_WEI;
  process.env.SPONSOR_ACCOUNT_DAILY_WEI = "1";
  await refusal("over the account's share", good, 429, "sponsor-account-limit");
  budget.forget();
  delete process.env.SPONSOR_ACCOUNT_DAILY_WEI;
  delete process.env.SPONSOR_IP_DAILY_WEI;

  const before = await usdcOf(chain.sponsor);
  const funded = await ask(good);
  check(funded.status === 200 && funded.body.topUp?.amount === built.topUp.toString(), `station funds a payment with exactly ${built.topUp} wei (${funded.status}${funded.body.error ? ": " + funded.body.error : ""})`);
  if (funded.status === 200) {
    const again = await ask(good);
    check((again.status === 200 && again.body.topUp.sent === false) || again.body.code === "stale", "asking again sends nothing more");
    // Submitted by the station itself once the top-up lands. This script stays silent.
    const receipt = await waitReceipt(funded.body.hash as Hex, 120_000).catch(() => null);
    check(receipt?.frameReceipts?.length === good.frames.length && receipt.frameReceipts.every((f) => f.status === "0x1"), `the station submitted it, and every frame succeeded (block ${receipt ? Number(receipt.blockNumber) : "none"})`);
    check(receipt?.payer?.toLowerCase() === alice.address, "the account is the payer");
    check((await usdcOf(chain.sponsor)) - before === built.repay && (await usdcOf(alice.address)) === 99_000_000n - built.repay, `it repaid ${Number(built.repay) / 1e6} test USDC`);
    await refusal("the same transaction once it landed", good, 409, "stale");
  }

  const store = Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
  if (!store) skip("the Blob store", "none is set here (BLOB_READ_WRITE_TOKEN), so the next records are kept in memory");
  {
    const record: RecoveryRecord = { v: 2, account: alice.address, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: toHex(randomBytes(32)) };
    const id = toHex(randomBytes(32));
    const save = (id: Hex, by: Key, record: RecoveryRecord, member?: Key) => {
      const ts = Date.now();
      const message = recoveryMessage(id, record, ts);
      return call(recovery.PUT, "PUT", { id, record, ts, auth: authFor(by, message), member: member && { account: member.address, auth: authFor(member, message) } });
    };
    const lookup = () => call(recovery.GET, "GET", undefined, { url: `http://localhost/api/recovery?id=${id}` });
    const saved = await save(id, alice, record);
    check(saved.status === 200 && (await lookup()).body.records?.length === 1, `recovery saves and returns the account's record (${saved.status}${saved.body.error ? ": " + saved.body.error : ""})`);
    check((await save(id, alice, record)).status === 200 && (await lookup()).body.records?.length === 1, store ? "and replaces it: the real store accepts the conditional write" : "and replaces it");
    check((await save(toHex(randomBytes(32)), bob, record)).status === 401, "recovery refuses another key");
    const other = { ...record, account: bob.address };
    check((await save(id, bob, other)).status === 403, "recovery takes a new account under a used passkey only with a member's signature");
    check((await save(id, bob, other, alice)).status === 200 && (await lookup()).body.records?.length === 2, "and with alice's co-signature bob joins");
    const subscription: PushRecord = { v: 1, account: alice.address, subscription: { endpoint: `https://fcm.googleapis.com/fcm/send/qrypt-api-check-${randomBytes(6).toString("hex")}`, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA", auth: "tBHItJI5svbpez7KI4CCXg" } } };
    const ts = Date.now();
    const accepted = await call(push.POST, "POST", { record: subscription, ts, auth: authFor(alice, pushMessage(subscription, ts)) });
    check(accepted.status === 200, `push accepts the account's key (${accepted.status})`);
    await unsubscribe((r) => r.account === alice.address);
    if (store) {
      await del(`recovery/${id}/records.json`);
      const { blobs } = await list({ prefix: `${process.env.LIMITS_PREFIX}/` });
      if (blobs.length) await del(blobs.map((b) => b.pathname));
    }
  }
}

const required = process.env.QRYPT_REQUIRE_LIVE === "1" && skipped.length > 0;
if (required) check(false, `QRYPT_REQUIRE_LIVE=1, and these did not run: ${skipped.join(", ")}`);
console.log(failed() ? `FAIL ${failed()} check(s)` : skipped.length ? `SKIPPED ${skipped.join(" and ")}. The offline checks passed.` : "PASS");
process.exit(failed() ? 1 : 0);
