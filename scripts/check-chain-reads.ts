// The wallet's reads that share a request, against a relay stub: the unlisted tokens a replaced phrase leaves behind, and a
// swap quote. What they return must not depend on how the reads travel, and only a revert ends a quote without another try.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { encodeAbiParameters, getAddress, keccak256, pad, toHex, type Address, type Hex } from "viem";
import { deployment } from "../packages/protocol/src/deployment.ts";
import type { UniswapDeployment } from "../app/src/lib/uniswap-v4.ts";

type Ask = { id: number; method: string; params: [{ to: Address; data: Hex }] };
type Answer = { result: unknown } | { error: { code: number; message: string } };
Object.assign(globalThis, { location: { protocol: "https:" } });

let requests: Ask[][] = [];
/** Requests in flight one after another: those that start before any answer is back count as one. */
let rounds = 0;
let flying = 0;
let respond: (ask: Ask) => Answer;
/** Fails a whole request, as a dropped connection or a 5xx does. */
let broken: (nth: number, asks: Ask[]) => Response | Error | null;
globalThis.fetch = async (_, init) => {
  const body = JSON.parse(String(init!.body)) as Ask | Ask[];
  const asks = [body].flat();
  requests.push(asks);
  assert(asks.length <= 20, "the relay takes at most 20 calls");
  const bad = broken(requests.length, asks);
  if (!flying++) rounds++;
  await new Promise((r) => setTimeout(r, 5));
  flying--;
  if (bad instanceof Error) throw bad;
  if (bad) return bad;
  const answers = asks.map((a) => ({ jsonrpc: "2.0", id: a.id, ...respond(a) }));
  return Response.json(Array.isArray(body) ? answers : answers[0]);
};
beforeEach(() => {
  requests = [];
  rounds = 0;
  broken = () => null;
});
const { client, otherHoldings } = await import("../app/src/lib/hegota/chain.ts");
const { findRoute, quote } = await import("../app/src/lib/swap.ts");

const ME = "0x1111111111111111111111111111111111111111";
const BALANCE = "0x70a08231";
const SYMBOL = "0x95d89b41";
const DECIMALS = "0x313ce567";
const word = (n: number) => pad(toHex(n), { size: 32 });
const named = (s: string) => encodeAbiParameters([{ type: "string" }], [s]);
const tokenAt = (i: number) => pad(toHex(0xa1 + i), { size: 20 });
const revert = { error: { code: 3, message: "execution reverted" } };
const calls = () => requests.flat().filter((a) => a.method === "eth_call");

/** `n` strangers holding i + 1 each, named T<i>, with 6 decimals; `odd` answers for some of them instead. */
function strangers(n: number, odd: Record<number, (kind: string) => Answer | undefined> = {}) {
  respond = ({ method, params: [p] }) => {
    if (method === "eth_getLogs")
      return { result: Array.from({ length: n }, (_, i) => ({ address: tokenAt(i), topics: [keccak256(toHex("Transfer(address,address,uint256)")), pad(ME), pad(ME)], data: "0x01" })) };
    const i = Number(BigInt(p.to)) - 0xa1;
    const kind = p.data.slice(0, 10);
    return odd[i]?.(kind) ?? { result: kind === BALANCE ? word(i + 1) : kind === SYMBOL ? named("T" + i) : word(6) };
  };
}
const held = (i: number) => ({ address: getAddress(tokenAt(i)), symbol: "T" + i, decimals: 6, balance: BigInt(i + 1) });
const unread = (i: number) => ({ address: getAddress(tokenAt(i)), symbol: "token", decimals: 0, balance: null });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

test("unlisted tokens keep their order and take three rounds however many there are", async () => {
  for (const n of [0, 1, 12, 40]) {
    strangers(n);
    requests = [];
    rounds = 0;
    assert.deepEqual(await otherHoldings(ME, 100_000), [...range(0, Math.min(n, 12)).map(held), ...range(12, n).map(unread)]);
    assert.equal(rounds, n ? 3 : 1, n + " tokens");
    assert.equal(calls().length, 3 * Math.min(n, 12), "no reads for the tokens past the limit");
  }
});

test("each unlisted token is judged by its own answers", async () => {
  strangers(8, {
    1: () => ({ error: { code: -32603, message: "upstream timed out" } }),
    2: () => revert,
    3: (kind) => (kind === SYMBOL ? { result: "0xdeadbeef" } : undefined),
    4: (kind) => (kind === BALANCE ? { result: "0x" } : undefined),
    5: (kind) => (kind === BALANCE ? { result: word(0) } : undefined),
    6: (kind) => (kind === BALANCE ? undefined : revert),
  });
  assert.deepEqual(await otherHoldings(ME, 100), [held(0), unread(1), { ...held(3), symbol: "token" }, { ...held(6), symbol: "token", decimals: 18 }, held(7)]);
  assert.equal(calls().length, 9 + 2 * 4, "only a token with a balance is asked for its name, and only the lost read goes again");
});

test("a connection that drops after the search still names every token", async () => {
  strangers(14);
  // Before the balances, then between the balances and the decimals, without which an amount would be wrong.
  for (const last of [1, 2]) {
    requests = [];
    broken = (nth) => (nth > last ? new TypeError("Failed to fetch") : null);
    assert.deepEqual(await otherHoldings(ME, 100), range(0, 14).map(unread));
  }
});

const unavailable = () => Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Hegotá RPC unavailable" } }, { status: 502 });

test("a token that hangs the request it shares costs the others nothing", async () => {
  for (const kind of [BALANCE, SYMBOL, DECIMALS]) {
    strangers(12);
    requests = [];
    broken = (_, asks) => (asks.some((a) => a.method === "eth_call" && a.params[0].to === tokenAt(3) && a.params[0].data.startsWith(kind)) ? unavailable() : null);
    const odd = kind === SYMBOL ? { ...held(3), symbol: "token" } : unread(3);
    assert.deepEqual(await otherHoldings(ME, 100), range(0, 12).map((i) => (i === 3 ? odd : held(i))));
  }
});

test("a node that cannot answer is not a contract that refuses", async () => {
  // Nodes that lag, miss state, or do not take the call, in the words and codes they use.
  for (const error of [
    { code: -32000, message: "header not found" },
    { code: -32000, message: "missing trie node 5f1c (path 0a)" },
    { code: -32000, message: "request timed out" },
    { code: -32001, message: "block not found: 0x64" },
    { code: -32600, message: "batch limit exceeded" },
    { code: -32602, message: "invalid block tag" },
  ])
    for (const kind of [BALANCE, DECIMALS]) {
      strangers(3, { 1: (k) => (k === kind ? { error } : undefined) });
      assert.deepEqual(await otherHoldings(ME, 100), [held(0), unread(1), held(2)], error.message);
      let failures = 1;
      strangers(3, { 1: (k) => (k === kind && failures-- > 0 ? { error } : undefined) });
      assert.deepEqual(await otherHoldings(ME, 100), range(0, 3).map(held), error.message + ", once");
    }
});

test("a node that refuses the whole batch loses no token", async () => {
  strangers(12);
  broken = (_, asks) => (asks.length > 1 ? Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch too large" } }) : null);
  assert.deepEqual(await otherHoldings(ME, 100), range(0, 12).map(held));
});

test("unlisted tokens are read at the block their transfers were searched up to", async () => {
  strangers(2);
  await otherHoldings(ME, 100);
  assert.deepEqual([...new Set(calls().map((a) => (a.params as unknown[])[1]))], [toHex(100)]);
});

const u = deployment.uniswap as UniswapDeployment;
const route = findRoute(u, deployment.usdc as Address, deployment.tokens[0].address as Address)!;
const uints = (...n: bigint[]) => ({ result: encodeAbiParameters(n.map(() => ({ type: "uint256" })), n) });
const pools = ({ params: [p] }: Ask): Answer => (p.to.toLowerCase() === u.quoter.toLowerCase() ? uints(4_980_000n, 100_000n) : uints(2n ** 96n, 0n, 0n, 500n));
const asked = () => calls().filter((a) => a.params[0].to.toLowerCase() === u.quoter.toLowerCase()).length;
const get = () => quote(client as never, u, route, 5_000_000n);

test("a quote and its prices take one request", async () => {
  respond = pools;
  const q = await get();
  assert.deepEqual([q.amountOut, q.amountAtMid], [4_980_000n, 5_000_000n]);
  assert.equal(requests.length, 1);
});

test("a quote that reverts is not asked again, whichever code the node gives a revert", async () => {
  for (const code of [3, -32000, -32015, -32603]) {
    requests = [];
    respond = (a) => (a.params[0].to.toLowerCase() === u.quoter.toLowerCase() ? { error: { code, message: "execution reverted" } } : pools(a));
    await assert.rejects(get(), /No quote: the pool doesn't have enough liquidity/);
    assert.equal(asked(), 1, "code " + code);
  }
});

test("a quote is asked again after a lost connection, a timeout, a 5xx and an error that is not a revert", async () => {
  respond = pools;
  for (const fault of [() => new TypeError("Failed to fetch"), () => new DOMException("The operation timed out.", "TimeoutError"), unavailable, () => new Response("<html>", { status: 504 })]) {
    requests = [];
    broken = (nth) => (nth <= 2 ? fault() : null);
    assert.equal((await get()).amountOut, 4_980_000n);
  }
  broken = () => null;
  let failures = 2;
  respond = (a) => (failures-- > 0 ? { error: { code: -32603, message: "upstream timed out" } } : pools(a));
  assert.equal((await get()).amountOut, 4_980_000n);
});
