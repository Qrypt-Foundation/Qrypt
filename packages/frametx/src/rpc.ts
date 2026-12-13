import type { Address, Hex } from "viem";
import { encodeTx, type FrameTx } from "./tx.js";

export class RpcError extends Error {
  readonly method: string;
  readonly data?: unknown;
  constructor(method: string, message: string, data?: unknown) {
    super(message);
    this.method = method;
    this.data = data;
  }
}

/** The innermost node message, unwrapped from the eRPC proxy's `ErrUpstreamsExhausted` envelope when present. */
function nodeMessage(error: { message?: string; data?: unknown; cause?: unknown }): string {
  const text = JSON.stringify(error);
  const inner = [...text.matchAll(/"ErrJsonRpcException[A-Za-z]*","message":"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]!);
  return inner[0] ?? error.message ?? text;
}

export async function rpc<T = unknown>(url: string, method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await res.json().catch(() => {
    throw new RpcError(method, `${method}: HTTP ${res.status}`);
  });
  if (body.error) throw new RpcError(method, nodeMessage(body.error), body.error.data);
  return body.result as T;
}

export const sendFrameTx = (url: string, tx: FrameTx) => rpc<Hex>(url, "eth_sendRawTransaction", [encodeTx(tx)]);

export const accountNonce = async (url: string, account: Address) =>
  BigInt(await rpc<Hex>(url, "eth_getTransactionCount", [account, "pending"]));

export interface FrameReceipt {
  status: Hex;
  gasUsed: Hex;
  executionGasUsed?: Hex;
  stateGasUsed?: Hex;
  logs: unknown[];
}

export interface FrameTxReceipt {
  transactionHash: Hex;
  blockNumber: Hex;
  blockHash: Hex;
  status: Hex;
  gasUsed: Hex;
  effectiveGasPrice?: Hex;
  payer?: Address;
  frameReceipts?: FrameReceipt[];
  logs: unknown[];
}

export const getReceipt = (url: string, hash: Hex) => rpc<FrameTxReceipt | null>(url, "eth_getTransactionReceipt", [hash]);

/** Polls until the transaction is in a block. A frame transaction that is included always has a payer, so `status`
 * reflects its execution body; the VERIFY frames passed or it would never have been included. */
export async function waitForReceipt(url: string, hash: Hex, timeoutMs = 120_000): Promise<FrameTxReceipt> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const receipt = await getReceipt(url, hash).catch(() => null);
    if (receipt) return receipt;
    await new Promise((r) => setTimeout(r, 2_000));
  }
  throw new Error(`transaction ${hash} was not included within ${timeoutMs / 1000}s`);
}

/** Plain-language reading of a Nethermind frame-transaction rejection. */
export function explainRejection(message: string): string {
  const rules: [RegExp, string][] = [
    [/validation prefix frame reverted/, "a VERIFY frame reverted: the signature, the sponsor approval or the account check failed"],
    [/VerifyGasTooHigh|validation prefix costs/i, "the VERIFY frames declare more than the 500k public-mempool budget"],
    [/legacy nonce/, "the transaction must carry a nonce-key list"],
    [/nonce too low|OldNonce/i, "the nonce was already used; refresh and retry"],
    [/insufficient|balance/i, "the payer cannot cover the transaction's max fee"],
  ];
  return rules.find(([re]) => re.test(message))?.[1] ?? message;
}
