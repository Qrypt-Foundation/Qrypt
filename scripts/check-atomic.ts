// Does Daisugi honour EIP-8141's ATOMIC_BATCH flag? Sends [approve(spender, n), a call that reverts] twice from the CLI
// demo account: atomic (the approval must be undone) and not atomic (the approval must stay). Run: pnpm check:atomic
import { encodeFunctionData, erc20Abi, maxUint256, type Address } from "viem";
import { demo } from "./lib/demo.ts";

const SPENDER = "0x000000000000000000000000000000000000a70a" as Address;

async function main() {
  const { client, d, run } = await demo();
  const token = d.tokens[0]!.address;
  const allowance = () => client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [d.account, SPENDER] });

  async function attempt(atomic: boolean, amount: bigint) {
    const { receipt } = await run(
      [
        { to: token, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, amount] }), label: `approve ${amount}` },
        // Transferring more USDC than the account holds always reverts.
        { to: d.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [SPENDER, maxUint256] }), label: "reverting transfer" },
      ],
      { atomic },
    );
    const after = await allowance();
    console.log(`- atomic=${atomic}: block ${BigInt(receipt.blockNumber)}, frames ${receipt.frameReceipts?.map((f) => f.status).join(" ") ?? "?"}, allowance now ${after}`);
    return after;
  }

  const start = await allowance();
  console.log(`account ${d.account}, ${d.tokens[0]!.symbol} allowance to the test spender: ${start}`);
  const atomicAfter = await attempt(true, start + 111n);
  const plainAfter = await attempt(false, start + 222n);
  const ok = atomicAfter === start && plainAfter === start + 222n;
  console.log(ok ? "PASS: ATOMIC_BATCH undoes the batch; without it the approval stays" : "FAIL");
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
