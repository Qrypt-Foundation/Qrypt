// A deployed site's API, live on the Hegotá network in networks.json: onboard a fresh v3 account, then a sponsored test
// USDC payment whose sponsor signature comes from the deployment and which is submitted through its relay, and an
// auth-protected recovery write. QRYPT_PAYMENT=station pays through the gas station instead (POST /api/station, then a
// self-paid transaction that repays in USDC). QRYPT_BASE is the site (default https://www.qrypt.money); QRYPT_COOKIE
// passes a preview's share cookie.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { sha256, toHex, type Address, type Hex } from "viem";
import { chainIdHex, networkLabel } from "../packages/protocol/src/networks.ts";
import { erc20TransferCall } from "../packages/protocol/src/hegota-account/index.ts";
import { authMessage40 } from "../packages/protocol/src/hegota-account/server.ts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { SPONSOR, USDC, accountOf, assertIncluded, leanAccount, receiptOf, sendV3, type Read } from "./lib/hegota-v3.ts";

const BASE = process.env.QRYPT_BASE ?? "https://www.qrypt.money";
const STATION = process.env.QRYPT_PAYMENT === "station";
const headers = { "content-type": "application/json", ...(process.env.QRYPT_COOKIE ? { cookie: process.env.QRYPT_COOKIE } : {}) };
const post = async (path: string, body: unknown) => {
  const r = await fetch(BASE + path, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};
let id = 0;
const relay: Read = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
  const { body } = await post("/api/hegota", { jsonrpc: "2.0", id: ++id, method, params });
  if (body.error) throw Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result as T;
};
const ok = (cond: unknown, what: string) => {
  assert(cond, what);
  console.log("ok  ", what);
};

ok((await relay("eth_chainId")) === chainIdHex, `${BASE} relays ${networkLabel}`);
const terms = await fetch(BASE + "/api/sponsor", { headers }).then((r) => r.json() as Promise<Record<string, unknown>>);
ok(typeof terms.sponsor === "string" && terms.sponsor.toLowerCase() === SPONSOR && typeof terms.station === "object", "GET /api/sponsor returns the sponsor and station terms");
const { signer, pk, address: account } = leanAccount(randomBytes(SEED_LEN));

const onboard = await post("/api/onboard", { pk });
ok(onboard.status === 200 && onboard.body.created === true && onboard.body.account === account, `onboard deployed ${account}`);
const state = await accountOf(relay, account);
ok(state.deployed && state.key === pk, "the account runs account v3 with its first key");
ok(state.usdc === 100_000_000n && state.eth === 0n, "100 test USDC, no ETH needed");

if (STATION) {
  const top = await post("/api/station", { account });
  ok(top.status === 200 && top.body.sent === true, `the gas station topped the account up (${top.body.hash})`);
  for (let i = 0; i < 60 && (await accountOf(relay, account)).eth === 0n; i++) await new Promise((r) => setTimeout(r, 3000));
  ok((await accountOf(relay, account)).eth > 0n, "the top-up arrived");
}
const sent = await sendV3({
  read: relay,
  signer,
  account,
  calls: [erc20TransferCall(USDC, "0x000000000000000000000000000000000000dEaD", 1_000_000n)],
  payer: STATION ? "station" : "sponsor",
  cosign: async (tx) => {
    const sponsor = await post("/api/sponsor", { tx });
    assert(sponsor.status === 200 && typeof sponsor.body.signature === "string", "the deployed sponsor co-signed: " + JSON.stringify(sponsor.body));
    return sponsor.body.signature as Hex;
  },
});
ok(true, `submitted ${sent.hash} through the relay`);
const receipt = await receiptOf(relay, sent.hash);
assertIncluded(receipt, sent.tx.frames.length);
ok(true, `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
const payer = (STATION ? account : SPONSOR) as Address;
ok(receipt.payer?.toLowerCase() === payer.toLowerCase(), `${STATION ? "the account" : "the sponsor"} paid the gas; the account repaid ${Number(sent.repay) / 1e6} test USDC`);

const rid = sha256(toHex("qrypt-deployed-check/" + toHex(randomBytes(16))));
const record = { v: 1, account, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(64)), prfSalt: toHex(randomBytes(32)) } as unknown as RecoveryRecord;
const ts = Date.now();
const auth = { pk, signature: signDigest(signer, authMessage40(recoveryMessage(rid, record, ts))) };
const recovery = await fetch(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth }) });
ok(recovery.status === 200, "recovery write accepted with the account's leanSPHINCS auth");
const wrong = new LeanSphincs(randomBytes(SEED_LEN));
const forged = { pk: toHex(wrong.publicKey), signature: signDigest(wrong, authMessage40(recoveryMessage(rid, record, ts))) };
const refused = await fetch(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth: forged }) });
ok(refused.status === 401, "recovery write refused for another key");
console.log("PASS");
