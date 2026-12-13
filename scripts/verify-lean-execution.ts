// Read-only historical Daisugi checks. No signing keys or API required.
import assert from "node:assert/strict";
import { decodeFunctionData, encodeFunctionData, erc20Abi, parseAbi, toHex, type Hex, type Address } from "viem";
import { Flag, Mode, getReceipt, rpc, quoteUsdc, erc20Transfer } from "@qpay/frametx";
import { checkNetwork, daisugi } from "../packages/protocol/src/profiles.ts";
import d from "../deployments/701563864.json";

const url = "https://daisugi.fyi/rpc";
const wallet = "0x839c06fffb61f5d0e096d45d2d6d00386b5d6508";
const permit = d.uniswap.permit2 as Address;
const router = d.uniswap.universalRouter as Address;
const permitAbi = parseAbi([
  "function allowance(address,address,address) view returns (uint160,uint48,uint48)",
  "function approve(address,address,uint160,uint48)",
]);
const read = <T = Hex>(method: string, ...params: unknown[]) => rpc<T>(url, method, params);
const block = (n: number) => read<{ hash: Hex; timestamp: Hex }>("eth_getBlockByNumber", toHex(n), false);
checkNetwork(daisugi, await read("eth_chainId"), (await block(0)).hash);
type Tx = {
  from: string;
  nonce: Hex;
  chainId: Hex;
  type: Hex;
  maxFee: Hex;
  frames: { mode: Hex; target: string; flags: Hex; data: Hex; value: Hex }[];
};
async function evidence(hash: Hex, nonce: number, payer: string) {
  const [tx, r] = await Promise.all([read<Tx>("eth_getTransactionByHash", hash), getReceipt(url, hash)]);
  assert(r && r.transactionHash === hash && r.effectiveGasPrice && r.frameReceipts);
  const n = Number(r.blockNumber);
  const b = await block(n);
  assert.equal(r.blockHash, b.hash);
  assert.equal(Number(tx.type), 6);
  assert.equal(BigInt(tx.chainId), daisugi.chainId);
  assert.equal(tx.from.toLowerCase(), wallet);
  assert.equal(Number(tx.nonce), nonce);
  assert.equal(r.payer?.toLowerCase(), payer.toLowerCase());
  assert.equal(tx.frames.length, 4);
  assert.equal(r.frameReceipts.length, 4);
  const fee = BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
  assert(fee > 0n);
  return { tx, r, n, fee, time: BigInt(b.timestamp), statuses: r.frameReceipts.map((f) => Number(f.status)) };
}
async function snapshot(n: number) {
  const tag = toHex(n);
  const call = (to: string, data: Hex) => read("eth_call", { to, data }, tag);
  const tokens = (owner: Address) =>
    call(d.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner] })).then(BigInt);
  const [nonce, eth, usdc, approval, permitState] = await Promise.all([
    read("eth_getTransactionCount", wallet, tag).then(Number),
    read("eth_getBalance", wallet, tag).then(BigInt),
    tokens(wallet),
    call(d.usdc, encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [wallet, permit] })),
    call(
      permit,
      encodeFunctionData({ abi: permitAbi, functionName: "allowance", args: [wallet, d.usdc as Address, router] }),
    ),
  ]);
  assert.equal(approval.length, 66);
  assert.equal(permitState.length, 194);
  return { nonce, eth, usdc, approval, permitState };
}
async function rollback() {
  const { tx, r, n, fee, time, statuses } = await evidence(
    "0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050",
    7,
    wallet,
  );
  const [, approve, authorize, execute] = tx.frames;
  assert.deepEqual(
    [approve, authorize, execute].map((f) => f.target.toLowerCase()),
    [d.usdc, permit, router].map((a) => a.toLowerCase()),
  );
  assert.deepEqual(
    [approve, authorize, execute].map((f) => Number(f.flags)),
    [Flag.ATOMIC_BATCH, Flag.ATOMIC_BATCH, 0],
  );
  assert.equal(approve.data, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [permit, 100000n] }));
  assert.equal(
    authorize.data,
    encodeFunctionData({ abi: permitAbi, functionName: "approve", args: [d.usdc as Address, router, 100000n, 0] }),
  );
  const deadline = decodeFunctionData({
    abi: parseAbi(["function execute(bytes,bytes[],uint256) payable"]),
    data: execute.data,
  }).args[2];
  assert(time > deadline);
  assert.equal(Number(r.status), 0);
  assert.deepEqual(statuses, [1, 1, 1, 0]);
  assert.equal(n, 180370);
  const before = await snapshot(n - 1);
  const after = await snapshot(n);
  assert.equal(before.nonce, 7);
  assert.deepEqual(after, { ...before, eth: before.eth - fee, nonce: 8 });
  console.log("Both allowances and token balance unchanged. Only fee and nonce spent.");
}
await rollback();

async function sponsored() {
  const sponsor = d.sponsor as Address;
  const recipient = "0x7faa0913c6204fe952912bf4a40925d08bdad60e";
  const { tx, r, n, fee, statuses } = await evidence(
    "0x50e49a2bf7cf6239019ae90f5f40836774add21ae95277d82fd09492b467ac16",
    8,
    sponsor,
  );
  assert.equal(n, 180372);
  assert.equal(Number(r.status), 1);
  assert.deepEqual(statuses, [1, 1, 1, 1]);
  assert.deepEqual(
    tx.frames.map((f) => Number(f.mode)),
    [Mode.VERIFY, Mode.VERIFY, Mode.SENDER, Mode.SENDER],
  );
  assert.deepEqual(
    tx.frames.map((f) => Number(f.flags)),
    [Flag.EXECUTION, Flag.PAYMENT, 0, 0],
  );
  assert.deepEqual(
    tx.frames.slice(1).map((f) => f.target.toLowerCase()),
    [sponsor, d.usdc, d.usdc].map((a) => a.toLowerCase()),
  );
  const quoted = quoteUsdc(BigInt(tx.maxFee), BigInt(d.usdcPerEth));
  assert.equal(quoted, 39034n);
  assert.equal(tx.frames[2].data, erc20Transfer(sponsor, quoted));
  assert.equal(tx.frames[3].data, erc20Transfer(recipient, 100000n));
  const before = await snapshot(n - 1);
  const after = await snapshot(n);
  assert.equal(before.nonce, 8);
  assert.deepEqual(after, { ...before, nonce: 9, usdc: before.usdc - quoted - 100000n });
  const balance = async (owner: Address, height: number) =>
    BigInt(
      await read(
        "eth_call",
        { to: d.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner] }) },
        toHex(height),
      ),
    );
  const gas = async (height: number) => BigInt(await read("eth_getBalance", sponsor, toHex(height)));
  assert.equal((await balance(recipient, n)) - (await balance(recipient, n - 1)), 100000n);
  assert.equal((await balance(sponsor, n)) - (await balance(sponsor, n - 1)), quoted);
  assert.equal((await gas(n - 1)) - (await gas(n)), fee);
  console.log("Sponsor paid", fee, "wei. Wallet ETH unchanged. USDC repayment and recipient balances verified.");
}
await sponsored();
