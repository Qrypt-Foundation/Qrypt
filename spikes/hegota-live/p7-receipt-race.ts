// Probe 7: is a frame transaction's receipt stable right after inclusion? Sends sponsored test USDC payments and
// polls the receipt every 300 ms through the public RPC, logging each distinct answer.
import { randomBytes } from "node:crypto";
import { toHex, type Address, type Hex } from "viem";
import deployment from "../../deployments/705632405.json" with { type: "json" };
import { encodeHegota, hegotaHashes } from "../../packages/protocol/src/hegota.ts";
import { erc20TransferCall, fillSponsorProof, identityV2, sponsorDigest } from "../../packages/protocol/src/hegota-account/v2.ts";
import { buildSponsored } from "../../packages/protocol/src/hegota-account/sponsor.ts";
import { LeanSphincs, SEED_LEN, signHegota } from "../../packages/lean/hegota/protocol.ts";
import { eoa, read, waitReceipt, walletOf } from "../../scripts/lib/hegota-live.ts";
import { parseAbi } from "viem";

const usdc = deployment.usdc as Address;
const sponsor = eoa("sponsor").account;
const signer = new LeanSphincs(randomBytes(SEED_LEN));
const pk = toHex(signer.publicKey);
const account = identityV2(pk).address;
await waitReceipt(await walletOf(eoa("onboard").key).writeContract({ address: usdc, abi: parseAbi(["function mint(address,uint256)"]), functionName: "mint", args: [account, 100_000_000n] }));
for (let n = 0; n < 3; n++) {
  const head = await read<{ baseFeePerGas: Hex }>("eth_getBlockByNumber", "latest", false);
  const nonce = BigInt(await read("eth_getTransactionCount", account, "latest"));
  const active = (await read("eth_getCode", account, "latest")) !== "0x";
  const { tx } = buildSponsored(
    { pk, chainId: BigInt(deployment.chainId), nonce, active, maxFeePerGas: BigInt(head.baseFeePerGas) * 2n + 50_000_000n, priorityFeePerGas: 50_000_000n, calls: [erc20TransferCall(usdc, "0x000000000000000000000000000000000000dEaD", 100_000n)] },
    { sponsor: sponsor.address, usdc, usdcPerEth: BigInt(deployment.usdcPerEth) },
  );
  const lean = signHegota(tx, signer);
  const signed = fillSponsorProof(lean, await sponsor.sign({ hash: sponsorDigest(lean) }));
  const hash = hegotaHashes(signed).txHash;
  await read("eth_sendRawTransaction", encodeHegota(signed));
  const seen = new Map<string, number>();
  const start = Date.now();
  let stableSince = 0;
  while (Date.now() - start < 240_000) {
    type R = { status: Hex; blockNumber: Hex; blockHash: Hex; frameReceipts?: { status: Hex }[] } | null;
    const r = await read<R>("eth_getTransactionReceipt", hash).catch(() => null);
    const key = r ? `${Number(r.blockNumber)} ${r.blockHash.slice(0, 10)} status ${r.status} frames ${r.frameReceipts?.map((f) => Number(f.status)).join("")}` : "none";
    if (!seen.has(key)) { seen.set(key, Date.now() - start); console.log(`tx ${n} +${Date.now() - start} ms: ${key}`); }
    if (r && !stableSince) stableSince = Date.now();
    if (stableSince && Date.now() - stableSince > 20_000) break;
    await new Promise((res) => setTimeout(res, 300));
  }
}
