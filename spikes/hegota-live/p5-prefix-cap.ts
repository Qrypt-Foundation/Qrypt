// Probe 5: where is the mempool's cap on the validation prefix (proof + VERIFY frame budgets)? Bracket it with the canary.
import { type Address } from "viem";
import { canary, checkLive, read, waitReceipt, net } from "../../scripts/lib/hegota-live.ts";
import { maxGas } from "../../packages/protocol/src/hegota-account/index.ts";
import { encodeHegota, hegotaHashes, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { hegotaFixture } from "../../packages/protocol/src/profiles.ts";
import { placeholderFrame, signHegota } from "../../packages/lean/hegota/protocol.ts";

for (const verifyGas of [Number(process.argv[2] ?? 85_000), Number(process.argv[3] ?? 70_000)]) {
  const tip = await checkLive();
  const c = canary();
  const tx: HegotaTx = {
    revision: hegotaFixture.envelope, chainId: net.chainId, nonce: BigInt(await read("eth_getTransactionCount", c.address, "latest")), sender: c.address.toLowerCase() as Address,
    frames: [
      placeholderFrame(c.signer),
      { mode: 1, flags: 3, target: null, execution: BigInt(verifyGas), state: 0n, value: 0n, data: "0x" },
      { mode: 2, flags: 0, target: "0xb45e90dcc789225c90eaed1447953ccaa0aa4d1a", execution: 30000n, state: 183600n, value: 1_000_000_000_000n, data: "0x" },
    ],
    maxFee: 0n, priorityFee: 10n ** 9n, blobs: [],
  };
  tx.maxFee = (BigInt(tip.baseFeePerGas) * 2n + tx.priorityFee) * maxGas(tx);
  const signed = signHegota(tx, c.signer);
  const sent = await read("eth_sendRawTransaction", encodeHegota(signed)).catch((e: Error) => "REJECTED " + e.message.split("\n")[0]);
  console.log(`prefix ${21300 + verifyGas} (proof 21,300 + VERIFY ${verifyGas}):`, String(sent).startsWith("REJECTED") ? sent : "admitted");
  if (!String(sent).startsWith("REJECTED")) console.log("  included block", Number((await waitReceipt(hegotaHashes(signed).txHash)).blockNumber));
}
