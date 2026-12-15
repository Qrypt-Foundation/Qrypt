// Probe 3: a lean account payment whose gas a sponsor EOA pays (secp256k1 proof + VERIFY approving payment).
import assert from "node:assert/strict";
import { concat, formatEther, hexToBytes, pad, parseSignature, toHex, type Address, type Hex } from "viem";
import { canary, checkLive, eoa, read, waitReceipt, net } from "../../scripts/lib/hegota-live.ts";
import { maxGas } from "../../packages/protocol/src/hegota-account/index.ts";
import { encodeHegota, hegotaHashes, type HegotaTx } from "../../packages/protocol/src/hegota.ts";
import { hegotaFixture } from "../../packages/protocol/src/profiles.ts";
import { placeholderFrame, signHegota } from "../../packages/lean/hegota/protocol.ts";

const tip = await checkLive();
const c = canary();
const sponsor = eoa("sponsor").account;
const to = eoa("onboard").account.address;
const nonce = BigInt(await read("eth_getTransactionCount", c.address, "latest"));
const secpProof = (sig: Hex): Hex => {
  if (sig === "0x") return toHex(new Uint8Array(65));
  const { r, s, yParity } = parseSignature(sig);
  return concat([toHex(yParity!, { size: 1 }), pad(r, { size: 32 }), pad(s, { size: 32 })]);
};
const secpFrame = (proof: Hex) => ({ mode: 3 as const, flags: 0, target: "0x00000000000000000000000000000000000081a1" as Address, execution: 3100n, state: 0n, value: 0n, data: concat([pad(sponsor.address.toLowerCase() as Hex, { size: 32 }), toHex(0, { size: 32 }), proof]) });
const tx: HegotaTx = {
  revision: hegotaFixture.envelope, chainId: net.chainId, nonce, sender: c.address.toLowerCase() as Address,
  frames: [
    placeholderFrame(c.signer),
    secpFrame(secpProof("0x")),
    { mode: 1, flags: 2, target: null, execution: 5000n, state: 0n, value: 0n, data: "0x" },
    { mode: 1, flags: 1, target: sponsor.address.toLowerCase() as Address, execution: 5000n, state: 0n, value: 0n, data: "0x" },
    { mode: 2, flags: 0, target: to.toLowerCase() as Address, execution: 30000n, state: 183600n, value: 1_000_000_000_000n, data: "0x" },
  ],
  maxFee: 0n, priorityFee: 10n ** 9n, blobs: [],
};
tx.maxFee = (BigInt(tip.baseFeePerGas) * 2n + tx.priorityFee) * maxGas(tx);
const lean = signHegota(tx, c.signer);
const { sigHash } = hegotaHashes(lean);
const sig = await sponsor.sign({ hash: sigHash });
lean.frames[1] = secpFrame(secpProof(sig));
const { txHash, sigHash: after } = hegotaHashes(lean);
assert.equal(after, sigHash);
const [accBefore, spBefore] = await Promise.all([read("eth_getBalance", c.address, "latest"), read("eth_getBalance", sponsor.address, "latest")]);
const sent = await read("eth_sendRawTransaction", encodeHegota(lean)).catch((e: Error) => "REJECTED " + e.message.split("\n")[0]);
console.log("send", sent);
if (String(sent).startsWith("REJECTED")) process.exit(1);
const r = await waitReceipt(txHash);
const at = r.blockNumber, prev = toHex(BigInt(at) - 1n);
const d = async (a: Address) => BigInt(await read("eth_getBalance", a, at)) - BigInt(await read("eth_getBalance", a, prev));
console.log("block", Number(at), "status", r.status, "payer", r.payer, "frames", r.frameReceipts?.map((f) => f.status).join(","), "gas", Number(r.gasUsed));
console.log("account delta", formatEther(await d(c.address)), "sponsor delta", formatEther(await d(sponsor.address)));
