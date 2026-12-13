import { createPublicClient, http, type PublicClient } from "viem";
import { falconFromSeed } from "@qpay/falcon";
import {
  buildWalletTx,
  rpcChainReads,
  sendFrameTx,
  signAndSponsor,
  sponsorSign,
  waitForReceipt,
  type Call,
  type Cosign,
} from "@qpay/frametx";
import { NODE_RPC, loadDeployment, type Deployment } from "./config.ts";
import { stateKey } from "./chain.ts";
import { loadSeed } from "./seed.ts";

/** Fee caps the CLI uses; base fee on Daisugi sits around 7 wei. */
export const FEES = { maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1_000_000n };

/** The demo account in `.qpay/`, co-signed by the local sponsor key exactly as api/sponsor would. */
export async function demo() {
  const client = createPublicClient({ transport: http(NODE_RPC) }) as PublicClient;
  const chainId = await client.getChainId();
  const d: Deployment = loadDeployment(chainId);
  const signer = falconFromSeed(loadSeed());
  const policy = { chainId: BigInt(chainId), sponsor: d.sponsor, usdc: d.usdc, usdcPerEth: BigInt(d.usdcPerEth), accountCodeHash: d.accountCodeHash, maxFeePerGasCap: 10n ** 10n };
  const cosign: Cosign = async (tx) => {
    const r = await sponsorSign(tx, policy, rpcChainReads(NODE_RPC, d.usdc), stateKey("sponsor"));
    if (!r.ok) throw new Error(`sponsor refused: ${r.reason}`);
    return r.signature;
  };

  /** Builds, signs, sponsors, sends and waits for a wallet transaction from the demo account. */
  async function run(calls: Call[], opts: { atomic?: boolean } = {}) {
    const nonce = BigInt(await client.getTransactionCount({ address: d.account, blockTag: "pending" }));
    const { tx, fee } = buildWalletTx({ chainId: BigInt(chainId), account: d.account, sponsor: d.sponsor, usdc: d.usdc, calls, nonce, usdcPerEth: BigInt(d.usdcPerEth), ...FEES, atomic: opts.atomic });
    const signed = await signAndSponsor(tx, (digest) => signer.sign(digest), cosign);
    const hash = await sendFrameTx(NODE_RPC, signed);
    return { hash, fee, receipt: await waitForReceipt(NODE_RPC, hash) };
  }
  return { client, chainId, d, signer, cosign, run };
}
