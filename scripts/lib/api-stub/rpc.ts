// A JSON-RPC node on localhost whose state the test scripts. It knows EIP-1559 transfers, test USDC mints, account v3
// deployments and frame transactions, and nothing else. No real chain is contacted.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, erc20Abi, keccak256, parseAbi, parseTransaction, recoverTransactionAddress, slice, size, toHex, type Address, type Hex } from "viem";
import { decodeHegota, txHash } from "../../../packages/protocol/src/hegota.ts";
import { network } from "../../../packages/protocol/src/networks.ts";
import { TIP_WEI } from "../../../packages/protocol/src/hegota-account/tx-v3.ts";
import { ACCOUNT_V3_ABI, CREATE2_DEPLOYER, LEANSPHINCS_VERIFIER, RUNTIME_V3, SELECTOR_V3, identityV3 } from "../../../packages/protocol/src/hegota-account/v3.ts";

const mintAbi = parseAbi(["function mint(address to, uint256 amount)"]);
interface Pooled {
  hash: Hex;
  from: string;
  to: string;
  nonce: number;
  value: bigint;
  data: Hex;
}
type Call = { to: string; data?: Hex; input?: Hex };

export async function startNode(chainId: bigint, usdcAddress: Address) {
  const s = {
    url: "",
    code: new Map<string, Hex>(),
    signer: new Map<string, Hex>(),
    nonce: new Map<string, number>(),
    usdc: new Map<string, bigint>(),
    eth: new Map<string, bigint>(),
    baseFee: 7n,
    /** How long every answer takes. */
    latencyMs: 0,
    /** Mine each transaction as it arrives. Off, `mine()` does. */
    auto: true,
    /** Accepted by the node and not mined, and everything it ever accepted. */
    pool: [] as Pooled[],
    accepted: [] as Pooled[],
    landed: new Set<string>(),
    /** Whether the pending state shows what the pool will change. */
    showsPending: false,
    /** An account whose latest state is shown as it was before anything landed. */
    lagging: "",
    genesis: network.genesisHash as string,
    /** Runs before a block is read. */
    beforeRead: null as (() => void) | null,
    /** Frame transactions it accepted, by hash, and whether it accepts any now. */
    frames: [] as string[],
    takesFrames: false,
    /** Answers the next EIP-1559 transaction with this error, or with a dropped connection after taking it. */
    next: null as { refuse: string } | "take-and-hang-up" | null,
    /** Asked before each EIP-1559 transaction is taken, and may set `next` for it. */
    before: null as ((t: { to: string; nonce: number; data: Hex }) => void | Promise<void>) | null,
    mine() {
      for (const t of s.pool.sort((a, b) => a.nonce - b.nonce)) apply(t);
      s.pool = [];
    },
    close: () => void server.close(),
  };
  const add = (m: Map<string, bigint>, a: string, n: bigint) => m.set(a, (m.get(a) ?? 0n) + n);
  function apply(t: Pooled) {
    s.nonce.set(t.from, t.nonce + 1);
    s.eth.set(t.from, (s.eth.get(t.from) ?? 0n) - t.value - 21_040n * TIP_WEI);
    s.landed.add(t.hash);
    if (t.to === CREATE2_DEPLOYER.toLowerCase()) {
      // salt ‖ initcode, which ends with verifier (20) ‖ 0x2828 ‖ key (40) ‖ 0x0000.
      const pk = slice(t.data, size(t.data) - 42, size(t.data) - 2);
      const { address } = identityV3(pk);
      if (!s.code.has(address)) deploy(address, pk);
    } else if (t.to === usdcAddress.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: mintAbi, data: t.data });
      add(s.usdc, args[0].toLowerCase(), args[1]);
    } else add(s.eth, t.to, t.value);
  }
  /** Puts a deployed v3 account with key `pk` at `address`. */
  function deploy(address: string, pk: Hex) {
    s.code.set(address, RUNTIME_V3);
    s.signer.set(address, pk);
    s.nonce.set(address, 1);
  }
  async function take(raw: Hex): Promise<Hex> {
    if (raw.startsWith("0x06")) return takeFrames(raw);
    const tx = parseTransaction(raw);
    await s.before?.({ to: tx.to!.toLowerCase(), nonce: tx.nonce ?? 0, data: tx.data ?? "0x" });
    const fault = s.next;
    s.next = null;
    if (fault && fault !== "take-and-hang-up") throw Error(fault.refuse);
    const from = (await recoverTransactionAddress({ serializedTransaction: raw as `0x02${string}` })).toLowerCase();
    const t = { hash: keccak256(raw), from, to: tx.to!.toLowerCase(), nonce: tx.nonce ?? 0, value: tx.value ?? 0n, data: tx.data ?? "0x" };
    if (s.pool.some((x) => x.hash === t.hash)) throw Error("already known");
    if (t.nonce < (s.nonce.get(from) ?? 0)) throw Error("nonce too low");
    if (s.pool.some((x) => x.from === from && x.nonce === t.nonce)) throw Error("replacement transaction underpriced");
    s.accepted.push(t);
    if (s.auto) apply(t);
    else s.pool.push(t);
    if (fault) throw "hang up";
    return t.hash;
  }
  /** Lands a frame transaction its sender can pay for. */
  function takeFrames(raw: Hex): Hex {
    const tx = decodeHegota(raw);
    const need = tx.maxFee + tx.frames.reduce((sum, f) => sum + f.value, 0n);
    if (!s.takesFrames || (s.eth.get(tx.sender) ?? 0n) < need) throw Error("validation prefix execution failed");
    if (BigInt(s.nonce.get(tx.sender) ?? 0) !== tx.nonce) throw Error("nonce too low");
    s.nonce.set(tx.sender, Number(tx.nonce) + 1);
    s.frames.push(txHash(tx));
    return txHash(tx);
  }
  /** Whether this read goes to a node that has not seen what happened to the account. Asked for a block, it answers from that. */
  const behind = (who: string, tag: unknown) => tag === "latest" && s.lagging === who;
  async function handle(method: string, p: unknown[]): Promise<unknown> {
    const who = typeof p[0] === "string" ? p[0].toLowerCase() : "";
    switch (method) {
      case "eth_chainId": return toHex(chainId);
      case "eth_getCode": return behind(who, p[1]) ? "0x" : (s.code.get(who) ?? "0x");
      case "eth_getTransactionCount": return toHex((s.nonce.get(who) ?? 0) + (p[1] === "pending" ? s.pool.filter((t) => t.from === who).length : 0));
      case "eth_getBalance": return toHex((s.eth.get(who) ?? 0n) + (p[1] === "pending" && s.showsPending ? s.pool.filter((t) => t.to === who).reduce((sum, t) => sum + t.value, 0n) : 0n));
      case "eth_estimateGas": return "0x30000";
      case "eth_getBlockByNumber":
        if (p[0] === "0x0") return { number: "0x0", hash: s.genesis, transactions: [] };
        s.beforeRead?.();
        return { number: "0x64", baseFeePerGas: toHex(s.baseFee), timestamp: "0x1", transactions: [] };
      case "eth_sendRawTransaction": return take(p[0] as Hex);
      case "eth_getTransactionReceipt": return s.landed.has(who) ? { transactionHash: who, status: "0x1", blockNumber: "0x64" } : null;
      case "eth_call": {
        const { to, data, input } = p[0] as Call;
        const calldata = (data ?? input)!;
        if (to.toLowerCase() === usdcAddress.toLowerCase()) {
          const { args } = decodeFunctionData({ abi: erc20Abi, data: calldata });
          const holder = (args![0] as string).toLowerCase();
          return encodeAbiParameters([{ type: "uint256" }], [behind(holder, p[1]) ? 0n : (s.usdc.get(holder) ?? 0n)]);
        }
        const key = s.signer.get(to.toLowerCase());
        return key && calldata === SELECTOR_V3.signer ? encodeFunctionResult({ abi: ACCOUNT_V3_ABI, functionName: "signer", result: [LEANSPHINCS_VERIFIER, key] }) : "0x";
      }
      default: throw Error(`the stub node has no ${method}`);
    }
  }
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    type Ask = { id: number; method: string; params?: unknown[] };
    const asked = JSON.parse(body) as Ask | Ask[];
    if (Array.isArray(asked)) {
      const answers = await Promise.all(asked.map(async ({ id, method, params }) => ({ jsonrpc: "2.0", id, result: await handle(method, params ?? []) })));
      return void res.setHeader("content-type", "application/json").end(JSON.stringify(answers));
    }
    const { id, method, params } = asked;
    if (s.latencyMs) await new Promise((r) => setTimeout(r, s.latencyMs));
    try {
      const result = await handle(method, params ?? []);
      res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (err) {
      if (err === "hang up") return void req.socket.destroy();
      res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: (err as Error).message } }));
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  s.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return Object.assign(s, { deploy });
}
