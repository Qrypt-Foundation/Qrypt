// Gas sponsorship paid in test USDC: the wallet builds the transaction with `buildSponsored`, the sponsor API checks it with
// `checkSponsored` before co-signing. Both sides import this file so they agree on the repay amount and the frame layout.
import { decodeFunctionData, erc20Abi, pad, type Address, type Hex } from "viem";
import type { HegotaTx } from "../hegota.ts";
import { CREATE2_DEPLOYER as CREATE2_DEPLOYER_ADDRESS, LEANSPHINCS_VERIFIER, SALT } from "./index.ts";
import { buildV2, erc20TransferCall, identityFor, initCodeV2, sponsorOf, validationPrefix, MEMPOOL_PREFIX_CAP, SECP256K1_VERIFIER, type BuildV2Params } from "./v2.ts";

export interface SponsorTerms {
  sponsor: Address;
  usdc: Address;
  /** USDC base units per 1 ETH. */
  usdcPerEth: bigint;
}

/** The USDC the account repays: the whole maximum fee at the fixed rate, rounded up. Unused gas is not refunded in USDC. */
export const repayUsdc = (maxFee: bigint, usdcPerEth: bigint) => (maxFee * usdcPerEth + 10n ** 18n - 1n) / 10n ** 18n;

/**
 * `buildV2` with the sponsor and a USDC repay as the first call, outside any atomic batch so a failed batch still repays.
 * The amount's own calldata bytes raise the maximum fee, so the repay grows until it covers the fee it produces.
 */
export function buildSponsored(p: Omit<BuildV2Params, "sponsor">, t: SponsorTerms): { tx: HegotaTx; repay: bigint } {
  let repay = 1n;
  for (let i = 0; i < 6; i++) {
    const tx = buildV2({ ...p, sponsor: t.sponsor, calls: [erc20TransferCall(t.usdc, t.sponsor, repay), ...p.calls] });
    const need = repayUsdc(tx.maxFee, t.usdcPerEth);
    if (repay >= need) return { tx, repay };
    repay = need;
  }
  throw Error("Could not price the network fee. Try again.");
}

/**
 * Pure policy for a transaction the sponsor is asked to co-sign. Returns the account and the repay, or throws a message
 * fit for the API response. The API adds chain checks: nonce, the account's USDC balance, the base fee.
 */
export function checkSponsored(tx: HegotaTx, t: SponsorTerms & { chainId: bigint; maxFeeWei: bigint; maxTipWei: bigint }) {
  const lower = (a: Address | null | undefined) => a?.toLowerCase();
  if (tx.chainId !== t.chainId) throw Error("wrong chain");
  if (lower(sponsorOf(tx)) !== lower(t.sponsor)) throw Error("not addressed to this sponsor");
  if (lower(tx.sender) === lower(t.sponsor)) throw Error("the sponsor cannot be the sender");
  if (tx.maxFee > t.maxFeeWei) throw Error("maximum fee above the sponsor's cap");
  if (tx.priorityFee > t.maxTipWei) throw Error("tip above the sponsor's cap");
  if (validationPrefix(tx).proofAndVerify >= MEMPOOL_PREFIX_CAP) throw Error("validation prefix over the mempool cap");
  // The sponsor's own secp256k1 proof of the signing hash must be there to fill in: without it the signature is useless.
  const sponsorKey = pad(t.sponsor.toLowerCase() as Address, { size: 32 });
  const sponsorProof = tx.frames.some(
    (f) => f.mode === 3 && lower(f.target) === SECP256K1_VERIFIER && f.data.slice(0, 66).toLowerCase() === sponsorKey && /^0+$/.test(f.data.slice(66, 130)),
  );
  if (!sponsorProof) throw Error("missing the sponsor's secp256k1 proof frame");
  const verifies = tx.frames.filter((f) => f.mode === 1);
  const own = verifies.filter((f) => f.target === null || lower(f.target) === lower(tx.sender));
  if (verifies.length !== 2 || own.length !== 1 || own[0].flags !== 2) throw Error("the account must approve execution only");
  if (tx.frames.some((f) => f.mode !== 3 && lower(f.target) === lower(t.sponsor) && !(f.mode === 1 && f.flags === 1)))
    throw Error("frames may not call the sponsor");
  // DEFAULT frames run as the entry point before the repay and the sponsor has already committed to the fee. The only one
  // `buildV2` emits is the account's own deploy, so refuse anything else: it could have changed the account's USDC
  // or burned the sponsor's gas on arbitrary calls.
  const defaults = tx.frames.filter((f) => f.mode === 0);
  if (defaults.length > 1) throw Error("only the account deploy may be a DEFAULT frame");
  if (defaults[0]) {
    const [d] = defaults;
    const keyHash = ("0x" + (d.data as string).slice(-64)) as Hex;
    const deploys = lower(d.target) === lower(CREATE2_DEPLOYER_ADDRESS) && d.flags === 0 && d.value === 0n &&
      d.data.toLowerCase() === (SALT + initCodeV2(LEANSPHINCS_VERIFIER, keyHash).slice(2)).toLowerCase() &&
      lower(identityFor(LEANSPHINCS_VERIFIER, keyHash).address) === lower(tx.sender);
    if (!deploys) throw Error("the only DEFAULT frame allowed deploys the sender account");
  }
  const senders = tx.frames.filter((f) => f.mode === 2);
  const repay = senders[0];
  if (!repay || lower(repay.target) !== lower(t.usdc) || repay.flags !== 0 || repay.value !== 0n) throw Error("the first call must repay USDC");
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: repay.data as Hex });
  if (functionName !== "transfer" || lower(args[0] as Address) !== lower(t.sponsor)) throw Error("the first call must repay USDC to the sponsor");
  const amount = args[1] as bigint;
  if (amount < repayUsdc(tx.maxFee, t.usdcPerEth)) throw Error("repay below the maximum fee");
  return { account: tx.sender as Address, repay: amount };
}
