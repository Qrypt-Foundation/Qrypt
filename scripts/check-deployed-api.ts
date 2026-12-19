// A deployed site's API, live on the Hegotá network in networks.json: onboard a fresh account, then a sponsored test USDC payment whose
// sponsor signature comes from the deployment and which is submitted through its relay. Also an auth-protected
// recovery write. QRYPT_BASE is the site (default https://www.qrypt.money); QRYPT_COOKIE passes a preview's share cookie.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { hashMessage, sha256, toHex, type Address, type Hex } from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import { chainIdHex, network, networkLabel } from "../packages/protocol/src/networks.ts";
import { encodeHegota, hegotaHashes } from "../packages/protocol/src/hegota.ts";
import { erc20TransferCall, fillSponsorProof, RUNTIME_V2, identityV2 } from "../packages/protocol/src/hegota-account/v2.ts";
import { buildSponsored } from "../packages/protocol/src/hegota-account/sponsor.ts";
import { LeanSphincs, SEED_LEN, signDigest, signHegota } from "../packages/lean/hegota/protocol.ts";
import { recoveryMessage, type RecoveryRecord } from "../app/src/lib/recovery-format.ts";

const BASE = process.env.QRYPT_BASE ?? "https://www.qrypt.money";
const headers = { "content-type": "application/json", ...(process.env.QRYPT_COOKIE ? { cookie: process.env.QRYPT_COOKIE } : {}) };
const post = async (path: string, body: unknown) => {
  const r = await fetch(BASE + path, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
};
let id = 0;
const relay = async <T = Hex>(method: string, ...params: unknown[]): Promise<T> => {
  const { body } = await post("/api/hegota", { jsonrpc: "2.0", id: ++id, method, params });
  if (body.error) throw Error(`${method}: ${JSON.stringify(body.error)}`);
  return body.result as T;
};
const ok = (cond: unknown, what: string) => {
  assert(cond, what);
  console.log("ok  ", what);
};

ok((await relay("eth_chainId")) === chainIdHex, `${BASE} relays ${networkLabel}`);
const signer = new LeanSphincs(randomBytes(SEED_LEN));
const pk = toHex(signer.publicKey);
const account = identityV2(pk).address;

const onboard = await post("/api/onboard", { pk });
ok(onboard.status === 200 && onboard.body.created === true && onboard.body.account === account, `onboard deployed ${account}`);
ok((await relay("eth_getCode", account, "latest")) === RUNTIME_V2, "the account runs RUNTIME_V2");

const usdc = deployment.usdc as Address;
const balanceOf = async (a: Address) =>
  BigInt(await relay("eth_call", { to: usdc, data: "0x70a08231" + a.slice(2).toLowerCase().padStart(64, "0") }, "latest"));
ok((await balanceOf(account)) === 100_000_000n, "100 test USDC, no ETH needed");

const head = await relay<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false);
const tip = 50_000_000n;
const { tx, repay } = buildSponsored(
  {
    pk,
    chainId: BigInt(deployment.chainId),
    nonce: BigInt(await relay("eth_getTransactionCount", account, "latest")),
    active: true,
    maxFeePerGas: BigInt(head.baseFeePerGas) * 2n + tip,
    priorityFeePerGas: tip,
    calls: [erc20TransferCall(usdc, "0x000000000000000000000000000000000000dEaD", 1_000_000n)],
  },
  { sponsor: deployment.sponsor as Address, usdc, usdcPerEth: BigInt(deployment.usdcPerEth) },
);
const leanSigned = signHegota(tx, signer);
const sponsor = await post("/api/sponsor", { tx: encodeHegota(leanSigned) });
ok(sponsor.status === 200 && typeof sponsor.body.signature === "string", "the deployed sponsor co-signed");
const signed = fillSponsorProof(leanSigned, sponsor.body.signature as Hex);
const hash = hegotaHashes(signed).txHash;
ok((await relay("eth_sendRawTransaction", encodeHegota(signed))) === hash, `submitted ${hash} through the relay`);
type Receipt = { status: Hex; blockNumber: Hex; payer?: Address; frameReceipts?: { status: Hex }[] };
let receipt: Receipt | null = null;
for (let i = 0; i < 140 && !receipt; i++) {
  receipt = await relay<Receipt | null>("eth_getTransactionReceipt", hash);
  if (!receipt) await new Promise((r) => setTimeout(r, 3000));
}
assert(receipt, "no receipt within 7 minutes");
ok(receipt.frameReceipts!.length > 0 && receipt.frameReceipts!.every((f) => f.status === "0x1"), `included in block ${Number(receipt.blockNumber)}, every frame succeeded`);
ok(receipt.payer?.toLowerCase() === deployment.sponsor.toLowerCase(), `the sponsor paid the gas; the account repaid ${Number(repay) / 1e6} test USDC`);

const rid = sha256(toHex("qrypt-deployed-check/" + toHex(randomBytes(16))));
const record = { v: 1, account, iv: toHex(randomBytes(12)), ct: toHex(randomBytes(64)), prfSalt: toHex(randomBytes(32)) } as unknown as RecoveryRecord;
const ts = Date.now();
const auth = { pk, signature: signDigest(signer, hashMessage(recoveryMessage(rid, record, ts))) };
const recovery = await fetch(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth }) });
ok(recovery.status === 200, "recovery write accepted with the account's leanSPHINCS auth");
const wrong = new LeanSphincs(randomBytes(SEED_LEN));
const forged = { pk: toHex(wrong.publicKey), signature: signDigest(wrong, hashMessage(recoveryMessage(rid, record, ts))) };
const refused = await fetch(BASE + "/api/recovery", { method: "PUT", headers, body: JSON.stringify({ id: rid, record, ts, auth: forged }) });
ok(refused.status === 401, "recovery write refused for another key");
console.log("PASS");
