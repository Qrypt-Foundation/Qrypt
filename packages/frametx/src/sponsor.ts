import { decodeFunctionData, encodeFunctionData, erc20Abi, formatUnits, isAddressEqual, keccak256, type Address, type Hex } from "viem";
import { secp256k1Signature, SECP256K1_SIG_BYTES } from "./eoa.js";
import { rpc } from "./rpc.js";
import { FALCON_SIG_BYTES, quoteUsdc } from "./wallet.js";
import { Flag, Mode, Scheme, sigHash, totalFrameGas, type FrameTx } from "./tx.js";

export interface SponsorPolicy {
  chainId: bigint;
  sponsor: Address;
  usdc: Address;
  usdcPerEth: bigint;
  /** keccak256 of the Qrypt account runtime code; only those accounts are sponsored. */
  accountCodeHash: Hex;
  lean?: { runtimePrefix: Hex; signatureBytes: number };
  /** Ceiling on `maxFee / total frame gas`, so a quote can't be gamed with an absurd fee cap. */
  maxFeePerGasCap: bigint;
}

export interface ChainReads {
  code(address: Address): Promise<Hex>;
  usdcBalance(holder: Address): Promise<bigint>;
}

export type SponsorVerdict = { ok: true; fee: bigint; digest: Hex } | { ok: false; reason: string };

const byteLength = (h: Hex) => (h.length - 2) / 2;
const usdc = (units: bigint) => `${formatUnits(units, 6)} USDC`;

/**
 * Whether the sponsor should pay for `tx`: it must be a Qrypt wallet transaction whose third frame repays the sponsor at
 * least the quote for the transaction's max fee, and the account must hold that much USDC now. The repayment runs after
 * payment is approved, so this off-chain check is what protects the sponsor; a repayment that still fails costs the
 * sponsor one transaction's gas.
 */
export async function checkSponsorable(tx: FrameTx, policy: SponsorPolicy, chain: ChainReads): Promise<SponsorVerdict> {
  const no = (reason: string): SponsorVerdict => ({ ok: false, reason });
  if (tx.chainId !== policy.chainId) return no(`wrong chain ${tx.chainId}`);
  const [verify, pay, repay, ...body] = tx.frames;
  if (!verify || !pay || !repay || body.length === 0) return no("expected account check, sponsor, repayment and at least one call");

  if (verify.mode !== Mode.VERIFY || verify.flags !== Flag.EXECUTION || (verify.target && !isAddressEqual(verify.target, tx.sender)))
    return no("frame 0 must be the account's VERIFY approving execution");
  if (pay.mode !== Mode.VERIFY || pay.flags !== Flag.PAYMENT || !pay.target || !isAddressEqual(pay.target, policy.sponsor) || pay.data !== "0x" || pay.value !== 0n)
    return no("frame 1 must be the sponsor's payment VERIFY");
  if (repay.mode !== Mode.SENDER || repay.flags !== 0 || !repay.target || !isAddressEqual(repay.target, policy.usdc) || repay.value !== 0n)
    return no("frame 2 must repay the sponsor in USDC");
  if (body.some((f) => f.mode === Mode.VERIFY)) return no("no VERIFY frames after the sponsor");

  let fee: bigint;
  try {
    const call = decodeFunctionData({ abi: erc20Abi, data: repay.data });
    if (call.functionName !== "transfer" || !isAddressEqual(call.args[0], policy.sponsor)) return no("frame 2 must transfer USDC to the sponsor");
    fee = call.args[1];
  } catch {
    return no("frame 2 is not an ERC-20 transfer");
  }

  const [user, sponsorSig, ...extra] = tx.signatures;
  if (extra.length || !user || !sponsorSig) return no("expected exactly the account and sponsor signatures");
  const lean = policy.lean && byteLength(user.signature) === policy.lean.signatureBytes ? policy.lean : null;
  if (user.scheme !== Scheme.ARBITRARY || user.msg !== null || user.signer !== null || (!lean && byteLength(user.signature) !== FALCON_SIG_BYTES)) return no("unsupported account signature");
  if (lean && (verify.limits.execution!==120000n || verify.value || verify.data!=="0x" || repay.limits.execution!==80000n || body.length!==1 || body[0].mode!==Mode.SENDER || body[0].flags!==0 || tx.fees.maxFee>100000000000000n)) return no("unsupported lean payment");
  if (sponsorSig.scheme !== Scheme.SECP256K1 || sponsorSig.msg !== null || !sponsorSig.signer || !isAddressEqual(sponsorSig.signer, policy.sponsor) || byteLength(sponsorSig.signature) !== SECP256K1_SIG_BYTES)
    return no("signature 1 must be the sponsor's secp256k1 slot");

  const gas = totalFrameGas(tx.frames);
  if (tx.fees.maxFee > gas * 2n * policy.maxFeePerGasCap) return no("max fee is above the sponsor's cap");
  const owed = quoteUsdc(tx.fees.maxFee, policy.usdcPerEth);
  if (fee < owed) return no(`fee ${usdc(fee)} is below the quote ${usdc(owed)}`);

  const runtime = await chain.code(tx.sender);
  if (lean) {
    // Only the trailing 32-byte public key may differ across deployed lean accounts.
    if (runtime.length !== lean.runtimePrefix.length + 64 || !runtime.startsWith(lean.runtimePrefix)) return no("unexpected lean account code");
  } else if (keccak256(runtime) !== policy.accountCodeHash) return no("sender is not a Qrypt account");
  const balance = await chain.usdcBalance(tx.sender);
  if (balance < fee) return no(`account holds ${usdc(balance)}, needs ${usdc(fee)} for gas`);

  return { ok: true, fee, digest: sigHash(tx) };
}

export async function sponsorSign(tx: FrameTx, policy: SponsorPolicy, chain: ChainReads, privateKey: Hex) {
  const verdict = await checkSponsorable(tx, policy, chain);
  if (!verdict.ok) return verdict;
  return { ...verdict, signature: await secp256k1Signature(verdict.digest, privateKey) };
}

/** Chain reads for `checkSponsorable` over plain JSON-RPC. */
export function rpcChainReads(rpcUrl: string, usdc: Address): ChainReads {
  return {
    code: (address) => rpc<Hex>(rpcUrl, "eth_getCode", [address, "latest"]),
    usdcBalance: async (holder) =>
      BigInt(await rpc<Hex>(rpcUrl, "eth_call", [{ to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [holder] }) }, "latest"])),
  };
}
