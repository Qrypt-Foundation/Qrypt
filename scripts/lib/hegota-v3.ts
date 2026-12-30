// Account v3 from Node, for the live checks and probes: build with buildV3, sign with every lean key, have the sponsor
// co-sign when it pays, send, and judge the receipt by its frames. Reads go through whatever JSON-RPC the caller passes
// (the node, or a deployed site's relay), so one helper serves both. Nothing prints a key.
import assert from "node:assert/strict";
import { encodeFunctionData, erc20Abi, recoverAddress, size, slice, toHex, type Address, type Hex } from "viem";
import { deployment } from "../../packages/protocol/src/deployment.ts";
import { network } from "../../packages/protocol/src/networks.ts";
import { encodeHegota, fillSecpProof, sigHash, txHash, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { signHegota, verifyHegota } from "../../packages/protocol/src/hegota-sign.ts";
import { RUNTIME_V3, SIGNER_CALLDATA, TIP_WEI, buildV3, decodeSigner, identityV3, maxCostV3, type CallV3, type PaymentV3 } from "../../packages/protocol/src/hegota-account/index.ts";
import { LeanSphincs } from "../../packages/lean/hegota/protocol.ts";

export type Read = <T = Hex>(method: string, ...params: unknown[]) => Promise<T>;
export type Payer = PaymentV3["kind"];

export const TIP = TIP_WEI;
export const USDC = deployment.usdc.toLowerCase() as Address;
export const SPONSOR = deployment.sponsor.toLowerCase() as Address;
export const terms = { sponsor: SPONSOR, usdc: USDC, usdcPerEth: BigInt(deployment.usdcPerEth) };
/** `balance` and `topUpFeeWei` price a `station` payment: the account's ETH, and `topUpFeeWei` of GET /api/sponsor. */
export const paymentOf = (kind: Payer, balance = 0n, topUpFeeWei = 0n): PaymentV3 =>
  kind === "self" ? { kind } : kind === "sponsor" ? { kind, ...terms } : { kind, ...terms, balance, topUpFeeWei };

/** A v3 account of one 32-byte keygen seed: the key, and the address its first key gives. */
export function leanAccount(seed: Uint8Array) {
  const signer = new LeanSphincs(seed);
  const pk = toHex(signer.publicKey);
  return { signer, pk, address: identityV3(pk).address };
}

export async function accountOf(read: Read, address: Address) {
  const [code, nonce, eth, usdc] = await Promise.all([
    read<Hex>("eth_getCode", address, "latest"),
    read<Hex>("eth_getTransactionCount", address, "latest"),
    read<Hex>("eth_getBalance", address, "latest"),
    read<Hex>("eth_call", { to: USDC, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] }) }, "latest"),
  ]);
  const deployed = code.toLowerCase() === RUNTIME_V3.toLowerCase();
  assert(code === "0x" || deployed, `${address} runs code that is not account v3`);
  const key = deployed ? decodeSigner(await read<Hex>("eth_call", { to: address, data: SIGNER_CALLDATA }, "latest")).key : null;
  return { deployed, key, nonce: BigInt(nonce), eth: BigInt(eth), usdc: BigInt(usdc) };
}

export async function feesOf(read: Read) {
  const head = await read<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false);
  return { maxFeePerGas: BigInt(head.baseFeePerGas) * 2n + TIP, priorityFeePerGas: TIP };
}

/** `POST /api/sponsor`'s answer filled in, after checking it recovers to the deployment's sponsor. */
export async function cosigned(tx: HegotaTx, signature: Hex) {
  assert.equal(size(signature), 65, "the sponsor's signature is 65 bytes");
  const v = Number(slice(signature, 64));
  const signer = await recoverAddress({
    hash: sigHash(tx),
    signature: { r: slice(signature, 0, 32), s: slice(signature, 32, 64), yParity: v >= 27 ? v - 27 : v },
  });
  assert.equal(signer.toLowerCase(), SPONSOR, "the sponsor's signature recovers to the deployment's sponsor");
  return fillSecpProof(tx, SPONSOR, signature);
}

export interface SendV3 {
  read: Read;
  signer: LeanSphincs;
  account: Address;
  calls: CallV3[];
  atomic?: boolean;
  payer: Payer;
  /** Signers of `extraProofs`, such as a rotation's new key. */
  extra?: LeanSphincs[];
  /** For `sponsor`: returns the sponsor's 65-byte signature for the lean-signed transaction. */
  cosign?: (raw: Hex) => Promise<Hex>;
  /** For `station`: asks the gas station to fund the signed transaction. Called only when the account cannot pay for it. */
  fund?: (raw: Hex) => Promise<unknown>;
  topUpFeeWei?: bigint;
}

/** Builds, signs and submits. Returns the hash the RPC answered with, which receipts are looked up by. */
export async function sendV3(o: SendV3) {
  const { nonce, eth } = await accountOf(o.read, o.account);
  const { tx, repay, topUp } = buildV3({
    chainId: network.chainId,
    account: o.account,
    publicKey: toHex(o.signer.publicKey),
    nonce,
    calls: o.calls,
    atomic: o.atomic,
    fees: await feesOf(o.read),
    payment: paymentOf(o.payer, eth, o.topUpFeeWei),
    extraProofs: o.extra?.map((s) => toHex(s.publicKey)),
  });
  let signed = [o.signer, ...(o.extra ?? [])].reduce((t, s) => signHegota(t, s), tx);
  assert(verifyHegota(signed).slice(0, 1 + (o.extra?.length ?? 0)).every(Boolean), "every lean proof verifies");
  if (o.payer === "sponsor") {
    assert(o.cosign, "a sponsored send needs the sponsor");
    signed = await cosigned(signed, await o.cosign(encodeHegota(signed)));
  }
  if (topUp) {
    assert(o.fund, "a transaction the account cannot pay for needs the gas station");
    await o.fund(encodeHegota(signed));
    const need = maxCostV3(signed).account;
    const end = Date.now() + 180_000;
    while ((await accountOf(o.read, o.account)).eth < need) {
      assert(Date.now() < end, "the top-up arrived within three minutes");
      await new Promise((res) => setTimeout(res, 3000));
    }
  }
  // EIP-8141 names a transaction by its signing hash. The gas station submits it too, so a node may know it by now, or have
  // included it.
  const hash = txHash(signed);
  const answer = await o.read<Hex>("eth_sendRawTransaction", encodeHegota(signed)).catch(async (e: Error) => {
    if (/already known|already imported/i.test(e.message) || (await o.read("eth_getTransactionReceipt", hash))) return hash;
    throw e;
  });
  assert.equal(answer.toLowerCase(), hash, "the RPC names the transaction by its signing hash");
  return { hash, tx: signed, repay };
}

export type FrameReceipt = { status: Hex; outcome?: string; gasUsed?: Hex | Hex[] };
export type ReceiptV3 = { transactionHash: Hex; blockNumber: Hex; blockHash: Hex; status: Hex; gasUsed: Hex; payer?: Address; frameReceipts?: FrameReceipt[] };
export const frameOk = (f: FrameReceipt) => (f.outcome ? f.outcome === "succeeded" : Number(f.status) === 1);

export async function receiptOf(read: Read, hash: Hex, timeoutMs = 420_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await read<ReceiptV3 | null>("eth_getTransactionReceipt", hash);
    // Some nodes behind the public RPC leave the frames out now and then.
    if (r?.frameReceipts) return r;
    await new Promise((res) => setTimeout(res, 3000));
  }
  throw Error(`no receipt for ${hash} within ${timeoutMs / 1000} s`);
}

/** Every frame took effect (EIP-8141 has no transaction-level status). */
export function assertIncluded(r: ReceiptV3, frames: number) {
  assert.equal(r.frameReceipts?.length, frames, "one receipt per frame");
  assert(r.frameReceipts!.every(frameOk), "every frame succeeded: " + JSON.stringify(r.frameReceipts!.map((f) => f.outcome ?? f.status)));
}
