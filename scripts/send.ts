// CLI payment from this machine's demo account: Falcon-signed, co-signed by the sponsor key in .qpay/, sent to the
// Daisugi public mempool. Asserts the recipient got the amount, the sponsor got the fee, and the account spent no ETH.
import { createPublicClient, erc20Abi, formatEther, formatUnits, http, type Address } from "viem";
import { falconFromSeed } from "@qpay/falcon";
import {
  buildQPayTx,
  bytesToHex,
  explainRejection,
  frameTxHash,
  hexToBytes,
  rpcChainReads,
  sendFrameTx,
  signFalcon,
  sponsorSign,
  waitForReceipt,
  withSponsorSignature,
} from "@qpay/frametx";
import { NODE_RPC, loadDeployment } from "./lib/config.ts";
import { stateKey } from "./lib/chain.ts";
import { loadSeed } from "./lib/seed.ts";

const RECIPIENT = (process.argv[2] ?? "0x000000000000000000000000000000000000dEaD") as Address;
const AMOUNT = BigInt(Math.round(Number(process.argv[3] ?? "5") * 1e6));
const TAMPER = process.argv.includes("--tamper");

async function main() {
  const client = createPublicClient({ transport: http(NODE_RPC) });
  const chainId = await client.getChainId();
  const d = loadDeployment(chainId);
  const usdcBalance = (a: Address) => client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });

  const { tx, fee } = buildQPayTx({
    chainId: BigInt(chainId),
    account: d.account,
    sponsor: d.sponsor,
    usdc: d.usdc,
    recipient: RECIPIENT,
    amount: AMOUNT,
    nonce: BigInt(await client.getTransactionCount({ address: d.account, blockTag: "pending" })),
    maxFeePerGas: BigInt(process.env.MAX_FEE_PER_GAS ?? 20_000_000),
    maxPriorityFeePerGas: BigInt(process.env.PRIORITY_FEE ?? 1_000_000),
    usdcPerEth: BigInt(d.usdcPerEth),
  });
  const signer = falconFromSeed(loadSeed());
  let signed = await signFalcon(tx, (digest) => signer.sign(digest));
  if (TAMPER) {
    const sig = hexToBytes(signed.signatures[0]!.signature);
    sig[100]! ^= 0x01;
    signed = { ...signed, signatures: signed.signatures.map((s, i) => (i === 0 ? { ...s, signature: bytesToHex(sig) } : s)) };
  }
  const policy = { chainId: BigInt(chainId), sponsor: d.sponsor, usdc: d.usdc, usdcPerEth: BigInt(d.usdcPerEth), accountCodeHash: d.accountCodeHash, maxFeePerGasCap: 10n ** 10n };
  const cosign = await sponsorSign(signed, policy, rpcChainReads(NODE_RPC, d.usdc), stateKey("sponsor"));
  if (!cosign.ok) throw new Error(`sponsor refused: ${cosign.reason}`);
  signed = withSponsorSignature(signed, cosign.signature);

  const before = { eth: await client.getBalance({ address: d.account }), recipient: await usdcBalance(RECIPIENT), sponsor: await usdcBalance(d.sponsor) };
  console.log(`account ${d.account}: ${formatEther(before.eth)} ETH, ${formatUnits(await usdcBalance(d.account), 6)} USDC`);
  console.log(`sending ${formatUnits(AMOUNT, 6)} USDC to ${RECIPIENT}, gas fee ${formatUnits(fee, 6)} USDC, max fee ${formatEther(tx.fees.maxFee)} ETH${TAMPER ? " (tampered signature)" : ""}`);
  console.log(`frame tx ${frameTxHash(signed)}`);

  let hash;
  try {
    hash = await sendFrameTx(NODE_RPC, signed);
  } catch (err) {
    const message = (err as Error).message;
    console.log(`rejected: ${message}\n          ${explainRejection(message)}`);
    process.exit(TAMPER ? 0 : 1);
  }
  if (TAMPER) {
    console.log(`FAIL: tampered transaction was admitted (${hash})`);
    process.exit(1);
  }
  console.log(`admitted ${hash}${hash === frameTxHash(signed) ? "" : " (differs from the locally computed hash)"}`);
  const receipt = await waitForReceipt(NODE_RPC, hash);
  console.log(`included in block ${BigInt(receipt.blockNumber)}, status ${receipt.status}, ${BigInt(receipt.gasUsed)} gas`);
  receipt.frameReceipts?.forEach((f, i) => console.log(`  frame ${i}: ${f.status === "0x1" ? "ok" : "failed"} ${BigInt(f.gasUsed)} gas`));
  const after = { eth: await client.getBalance({ address: d.account }), recipient: await usdcBalance(RECIPIENT), sponsor: await usdcBalance(d.sponsor) };
  console.log(`recipient USDC +${formatUnits(after.recipient - before.recipient, 6)}, sponsor USDC +${formatUnits(after.sponsor - before.sponsor, 6)}, account ETH ${formatEther(before.eth)} -> ${formatEther(after.eth)}`);
  const ok = receipt.status === "0x1" && after.recipient - before.recipient === AMOUNT && after.sponsor - before.sponsor === fee && after.eth === before.eth;
  console.log(ok ? "PASS" : "FAIL");
  if (!ok) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
