// The web wallet's server path without a browser: a fresh Falcon key is onboarded through api/onboard, pays through
// api/sponsor, and the sponsor refuses an underpaying transaction. Runs the handlers in-process against Daisugi.
import { createPublicClient, erc20Abi, http, type Address, type Hex } from "viem";
import { falconFromSeed } from "@qpay/falcon";
import { buildQPayTx, encodeTx, sendFrameTx, signFalcon, waitForReceipt, withSponsorSignature } from "@qpay/frametx";
import { NODE_RPC, loadDeployment } from "./lib/config.ts";
import { connect, stateKey } from "./lib/chain.ts";
import { nttKeyOf } from "./setup.ts";

process.env.ONBOARD_KEY ??= stateKey("onboard");
process.env.SPONSOR_KEY ??= stateKey("sponsor");
const { POST: onboard } = await import("../app/api/onboard.ts");
const { POST: sponsor } = await import("../app/api/sponsor.ts");

const post = async (handler: (r: Request) => Promise<Response>, body: unknown) => {
  const res = await handler(new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as Record<string, string> };
};
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exitCode = 1;
};

const ctx = await connect();
const d = loadDeployment(Number(ctx.chainId));
const client = createPublicClient({ transport: http(NODE_RPC) });
const usdc = (a: Address) => client.readContract({ address: d.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });

const signer = falconFromSeed(crypto.getRandomValues(new Uint8Array(32)));
const pubkey = await nttKeyOf(ctx, d.keyConverter, signer.publicKeyCoeffs);
const first = await post(onboard, { pubkey });
const account = first.body.account as Address;
check(first.status === 200 && first.body.created === (true as unknown as string), `onboard deployed ${account}`);
check((await client.getCode({ address: account })) !== undefined, "account has code");
check((await usdc(account)) === 100_000_000n, "account got 100 USDC");
const again = await post(onboard, { pubkey });
check(again.status === 200 && again.body.account === account && again.body.created === (false as unknown as string), "onboard is idempotent");

const params = {
  chainId: ctx.chainId,
  account,
  sponsor: d.sponsor,
  usdc: d.usdc,
  recipient: "0x000000000000000000000000000000000000dEaD" as Address,
  amount: 1_000_000n,
  nonce: BigInt(await client.getTransactionCount({ address: account, blockTag: "pending" })),
  maxFeePerGas: 20_000_000n,
  maxPriorityFeePerGas: 1_000_000n,
  usdcPerEth: BigInt(d.usdcPerEth),
};
const sign = (tx: Parameters<typeof signFalcon>[0]) => signFalcon(tx, (digest) => signer.sign(digest));

const cheap = await sign(buildQPayTx({ ...params, feeOverride: 1n }).tx);
const refused = await post(sponsor, { tx: encodeTx(cheap) });
check(refused.status === 422 && /below the quote/.test(refused.body.error ?? ""), `sponsor refuses an underpayment (${refused.body.error})`);

const { tx, fee } = buildQPayTx(params);
const signed = await sign(tx);
const cosigned = await post(sponsor, { tx: encodeTx(signed) });
check(cosigned.status === 200 && cosigned.body.fee === fee.toString(), `sponsor co-signs for ${fee} USDC units`);
const hash = await sendFrameTx(NODE_RPC, withSponsorSignature(signed, cosigned.body.signature as Hex));
const receipt = await waitForReceipt(NODE_RPC, hash);
check(receipt.status === "0x1" && (receipt.frameReceipts ?? []).every((f) => f.status === "0x1"), `payment included in block ${BigInt(receipt.blockNumber)} (${hash})`);
check((await usdc(account)) === 100_000_000n - 1_000_000n - fee, "account paid amount + fee in USDC");
check((await client.getBalance({ address: account })) === 0n, "account holds no ETH");
console.log(process.exitCode ? "FAIL" : "PASS");
