// Probe 1: fund devnet EOAs from the canary (SENDER value frames), then send a plain type-2 tx from one.
import { formatEther, parseEther } from "viem";
import { canarySend, eoa, read, walletOf, waitReceipt } from "../../scripts/lib/hegota-live.ts";

const want = { deployer: parseEther("3"), sponsor: parseEther("1"), onboard: parseEther("0.5") };
const targets = Object.entries(want).map(([name, value]) => ({ name, value, address: eoa(name).account.address }));
const need = [];
for (const t of targets) if (BigInt(await read("eth_getBalance", t.address, "latest")) < t.value / 2n) need.push(t);
if (need.length) {
  const r = await canarySend(need.map((t) => ({ mode: 2, flags: 0, target: t.address.toLowerCase() as `0x${string}`, execution: 30000n, state: 183600n, value: t.value, data: "0x" })));
  console.log("fund", r.transactionHash, "block", Number(r.blockNumber), "status", r.status, "frames", r.frameReceipts?.map((f) => f.status).join(","));
}
for (const t of targets) console.log(t.name, t.address, formatEther(BigInt(await read("eth_getBalance", t.address, "latest"))), "ETH");
const d = walletOf(eoa("deployer").key);
const hash = await d.sendTransaction({ to: d.account.address, value: 0n });
const r = await waitReceipt(hash);
console.log("type-2 self tx", hash, "block", Number(r.blockNumber), "status", r.status, "gas", Number(r.gasUsed));
