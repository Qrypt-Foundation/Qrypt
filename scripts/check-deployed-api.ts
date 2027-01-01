// A deployed site's API, live on the Hegotá network in networks.json: onboard a fresh v3 account, then a test USDC
// payment sponsored the way GET /api/sponsor says (the gas station funds the signed transaction, or the sponsor co-signs
// it) and submitted through its relay, and an auth-protected recovery write. QRYPT_BASE is the site (default
// https://www.qrypt.money); QRYPT_COOKIE passes a preview's share cookie.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { sha256, toHex, type Address, type Hex } from "viem";
import { chainIdHex, forNetwork, networkLabel } from "../packages/protocol/src/networks.ts";
import { erc20TransferCall } from "../packages/protocol/src/hegota-account/index.ts";
import { authMessage40 } from "../packages/protocol/src/hegota-account/server.ts";
import { LeanSphincs, SEED_LEN, signDigest } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";
import { SPONSOR, USDC, accountOf, assertIncluded, leanAccount, receiptOf, sendV3, type Read } from "./lib/hegota-v3.ts";

const BASE = process.env.QRYPT_BASE ?? "https://www.qrypt.money";
const headers = { "content-type": "application/json", ...forNetwork, ...(process.env.QRYPT_COOKIE ? { cookie: process.env.QRYPT_COOKIE } : {}) };
/**
 * Making a key or a signature can take longer than a server keeps an idle connection, and Node then fails on the closed one where
 * a browser opens another. Every endpoint here can be asked twice.
 */
const ask = (url: string, init?: RequestInit) =>
  fetch(url, init).catch((e: Error & { cause?: { code?: string } }) => {
    if (!["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"].includes(e.cause?.code ?? "")) throw e;
    return fetch(url, init);
  });
const post = async (path: string, body: unknown) => {
  const r = await ask(BASE + path, { method: "POST", headers, body: JSON.stringify(body) });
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
const terms = await ask(BASE + "/api/sponsor", { headers }).then((r) => r.json() as Promise<Record<string, unknown>>);
const { mode, topUpFeeWei } = terms;
ok(typeof terms.sponsor === "string" && terms.sponsor.toLowerCase() === SPONSOR && typeof topUpFeeWei === "string", `GET /api/sponsor returns the terms, mode ${mode}`);
assert(mode === "station" || mode === "pay", "the deployment sponsors transactions (SPONSOR_MODE)");
const { signer, pk, address: account } = leanAccount(randomBytes(SEED_LEN));

const onboard = await post("/api/onboard", { pk });
ok(onboard.status === 200 && onboard.body.created === true && onboard.body.account === account, `onboard deployed ${account}`);
const state = await accountOf(relay, account);
ok(state.deployed && state.key === pk, "the account runs account v3 with its first key");
ok(state.usdc === 100_000_000n && state.eth === 0n, "100 test USDC, no ETH needed");

const sent = await sendV3({
  read: relay,
  signer,
  account,
  calls: [erc20TransferCall(USDC, "0x000000000000000000000000000000000000dEaD", 1_000_000n)],
  payer: mode === "station" ? "station" : "sponsor",
  topUpFeeWei: BigInt(topUpFeeWei as string),
  fund: async (tx) => {
    const { status, body } = await post("/api/station", { tx });
    assert(status === 200 && (body.topUp as { sent?: boolean }).sent === true, "the gas station funded the transaction: " + JSON.stringify(body));
    const again = await post("/api/station", { tx });
    ok(again.status === 200 && (again.body.topUp as { sent?: boolean }).sent === false, "asking again sends nothing more");
  },
  cosign: async (tx) => {
    const { status, body } = await post("/api/sponsor", { tx });
    assert(status === 200 && typeof body.signature === "string", "the deployed sponsor co-signed: " + JSON.stringify(body));
    return body.signature as Hex;
  },
});
ok(true, `submitted ${sent.hash} through the relay`);
const receipt = await receiptOf(relay, sent.hash);
assertIncluded(receipt, sent.tx.frames.length);
ok(true, `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
const payer = (mode === "station" ? account : SPONSOR) as Address;
ok(receipt.payer?.toLowerCase() === payer.toLowerCase(), `${mode === "station" ? "the account" : "the sponsor"} paid the gas; the account repaid ${Number(sent.repay) / 1e6} test USDC`);

const rid = sha256(toHex("qrypt-deployed-check/" + toHex(randomBytes(16))));
const record: RecoveryRecord = { v: 2, account, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(48)), prfSalt: toHex(randomBytes(32)) };
const ts = Date.now();
const auth = { pk, signature: signDigest(signer, authMessage40(recoveryMessage(rid, record, ts))) };
const recovery = await ask(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth }) });
ok(recovery.status === 200, "recovery write accepted with the account's leanSPHINCS auth");
const wrong = new LeanSphincs(randomBytes(SEED_LEN));
const forged = { pk: toHex(wrong.publicKey), signature: signDigest(wrong, authMessage40(recoveryMessage(rid, record, ts))) };
const refused = await ask(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth: forged }) });
ok(refused.status === 401, "recovery write refused for another key");
console.log("PASS");
