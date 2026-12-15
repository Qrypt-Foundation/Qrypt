// Probe 4: does the public mempool admit, and the chain accept, a Falcon-512 PROOF frame checked by a contract verifier?
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { bytesToHex, concat, decodeFunctionResult, encodeFunctionData, hexToBytes, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";
import { canary, checkLive, read, waitReceipt, net } from "../../scripts/lib/hegota-live.ts";
import { forgeBytecode, place } from "../../scripts/lib/hegota-deploy.ts";
import { maxGas } from "../../packages/protocol/src/hegota-account/index.ts";
import { encodeHegota, hegotaHashes, type HegotaTx, type ProofFrame } from "../../packages/protocol/src/hegota.ts";
import { hegotaFixture } from "../../packages/protocol/src/profiles.ts";
import { placeholderFrame, signHegota } from "../../packages/lean/hegota/protocol.ts";
import { falconFromSeed } from "../../packages/falcon/src/index.ts";

const converter = await place(forgeBytecode("contracts/falcon", "FalconKeyConverter.sol"), undefined, "FalconKeyConverter");
const verifier = await place(forgeBytecode("contracts/falcon", "QryptFalconProofVerifier.sol"), undefined, "QryptFalconProofVerifier");
const seedPath = ".qpay/hegota-falcon-probe.seed";
if (!existsSync(seedPath)) writeFileSync(seedPath, randomBytes(32), { flag: "wx", mode: 0o600 });
const falcon = falconFromSeed(new Uint8Array(readFileSync(seedPath)));
const abi = parseAbi(["function toNttKey(bytes) pure returns (bytes)"]);
const ntt = decodeFunctionResult({ abi, functionName: "toNttKey", data: await read("eth_call", { to: converter, data: encodeFunctionData({ abi, functionName: "toNttKey", args: [bytesToHex(falcon.publicKeyCoeffs)] }) }, "latest") }) as Hex;
assert.equal((ntt.length - 2) / 2, 1024);
const key = keccak256(ntt);
const falconFrame = (sig: Hex): ProofFrame => ({ mode: 3, flags: 0, target: verifier.toLowerCase() as Address, execution: 450_000n, state: 0n, value: 0n, data: concat([key, toHex(0, { size: 32 }), ntt, sig]) });

const tip = await checkLive();
const c = canary();
const tx: HegotaTx = {
  revision: hegotaFixture.envelope, chainId: net.chainId, nonce: BigInt(await read("eth_getTransactionCount", c.address, "latest")), sender: c.address.toLowerCase() as Address,
  frames: [
    placeholderFrame(c.signer),
    falconFrame(toHex(new Uint8Array(1064))),
    { mode: 1, flags: 3, target: null, execution: 5000n, state: 0n, value: 0n, data: "0x" },
    { mode: 2, flags: 0, target: "0xb45e90dcc789225c90eaed1447953ccaa0aa4d1a", execution: 30000n, state: 183600n, value: 1_000_000_000_000n, data: "0x" },
  ],
  maxFee: 0n, priorityFee: 10n ** 9n, blobs: [],
};
tx.maxFee = (BigInt(tip.baseFeePerGas) * 2n + tx.priorityFee) * maxGas(tx);
const signed = signHegota(tx, c.signer);
const { sigHash } = hegotaHashes(signed);
signed.frames[1] = falconFrame(bytesToHex(falcon.sign(hexToBytes(sigHash))));
const { txHash, sigHash: after } = hegotaHashes(signed);
assert.equal(after, sigHash);
const direct = await read("eth_call", { to: verifier, data: signed.frames[1].data.slice(0) as Hex, gas: "0x1000000" }, "latest").then(() => "returns", (e: Error) => "reverts " + e.message.split("\n")[0]);
console.log("eth_call on the verifier with the claim:", direct);
const sent = await read("eth_sendRawTransaction", encodeHegota(signed)).catch((e: Error) => "REJECTED " + e.message.split("\n")[0]);
console.log("send", sent);
if (String(sent).startsWith("REJECTED")) process.exit(1);
const r = await waitReceipt(txHash);
console.log("block", Number(r.blockNumber), "status", r.status, "frames", r.frameReceipts?.map((f) => `${f.status}:${Number(f.gasUsed)}`).join(","), "gas", Number(r.gasUsed));
