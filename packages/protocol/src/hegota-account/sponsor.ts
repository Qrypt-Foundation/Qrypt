// Gas sponsorship paid in test USDC. The wallet builds with `buildV3` and the APIs check the result before the sponsor's ETH
// is committed, `checkStationV3` for the gas station and `checkSponsoredV3` for a co-signature, so both sides agree on the
// layout and the repay.
import { decodeFunctionData, erc20Abi, pad, size, type Address, type Hex } from "viem";
import {
  LEANSPHINCS_PROOF_GAS,
  LEANSPHINCS_VERIFIER,
  SECP256K1_PROOF_GAS,
  SECP256K1_VERIFIER,
  decodeClaim,
  maxGas,
  sigHash,
  type HegotaTx,
  type ProofFrame,
} from "../hegota.js";
import { verifyHegota } from "../hegota-sign.js";
import { MAX_VERIFY_GAS, REPAY_GAS, erc20TransferData, prefixExecution, repayUsdc, stationTopUp, valueOut, type SponsorTerms, type StationTerms } from "./tx-v3.js";
import { RUNTIME_V3, decodeSigner } from "./v3.js";

export { repayUsdc, type SponsorTerms } from "./tx-v3.js";

/** What both ways of sponsoring check a transaction against. */
interface CommonPolicy extends SponsorTerms {
  chainId: bigint;
  /** The most one transaction may escrow, and the highest tip per gas. */
  maxFeeWei: bigint;
  maxTipWei: bigint;
  /** `eth_getCode(tx.sender)`. */
  code: Hex;
  /** The raw return of `eth_call signer()` on `tx.sender`. */
  signer: Hex;
}
export type SponsorPolicyV3 = CommonPolicy;

export interface StationPolicyV3 extends CommonPolicy, StationTerms {
  /** `eth_getTransactionCount(tx.sender)`. */
  nonce: bigint;
  /** The account's test USDC, in base units. */
  usdcBalance: bigint;
}

export interface Sponsorable {
  account: Address;
  /** Test USDC base units the transaction repays. */
  repay: bigint;
  /** What the sponsor signs with secp256k1, no prefix: `sigHash(tx)`, the first 32 bytes of the SHAKE256 signing hash. */
  digest: Hex;
}

/**
 * The most one sponsored transaction may escrow, and the highest tip per gas: the sponsor's own ETH is on the line.
 * 0.0002 ETH is about 4,000,000 gas at the wallet's price (`TIP_WEI`), four times a rotation or a sweep. Keeping it near
 * real fees keeps one account's share of the daily cap from going in a few co-signatures that are never sent.
 */
export const SPONSOR_MAX_FEE_WEI = 2n * 10n ** 14n;
export const SPONSOR_MAX_TIP_WEI = 10n ** 9n;

/**
 * The most gas one sponsored transaction may declare. Its budgets are the sender's to choose, and the sponsor puts up the
 * price of all of them. The wallet's largest shape, a swap over two pools with its approvals, declares 2,348,666.
 */
export const SPONSOR_MAX_GAS = 2_500_000n;

/** The account moved on since the transaction was built (its nonce, its balance), so only a new one can work. */
export class StaleTransaction extends Error {}

/** Lean keys a sponsored transaction may prove besides the account's: one, a rotation's new key. */
const MAX_EXTRA_PROOFS = 1;

const lower = (a: Address | null | undefined) => a?.toLowerCase();
const isZero = (data: Hex) => /^0x0*$/.test(data);
const noData = (f: ProofFrame) => f.data === "0x" && f.value === 0n && f.state === 0n;
const ofSender = (f: ProofFrame, tx: HegotaTx) => f.target === null || lower(f.target) === lower(tx.sender);

/** The envelope and the sender: right chain, fees within the caps, no blobs, account v3 with a leanSPHINCS key. Returns the key. */
function checkSender(tx: HegotaTx, p: CommonPolicy): Hex {
  if (tx.chainId !== p.chainId) throw Error("wrong chain");
  if (lower(tx.sender) === lower(p.sponsor)) throw Error("the sponsor cannot be the sender");
  if (tx.maxFee > p.maxFeeWei) throw Error("maximum fee above the sponsor's cap");
  if (tx.priorityFee > p.maxTipWei) throw Error("tip above the sponsor's cap");
  if (tx.blobs.length) throw Error("blobs are not sponsored");
  if (maxGas(tx) > SPONSOR_MAX_GAS) throw Error(`the gas budgets add up to more than ${SPONSOR_MAX_GAS}`);
  if (p.code.toLowerCase() !== RUNTIME_V3.toLowerCase()) throw Error("the sender is not a Qrypt v3 account");
  let signer;
  try {
    signer = decodeSigner(p.signer);
  } catch {
    throw Error("could not read the account's key");
  }
  if (signer.verifier !== LEANSPHINCS_VERIFIER) throw Error("the account's key is not leanSPHINCS");
  return signer.key;
}

/** The account's own proofs: leanSPHINCS over the signing hash at the exact budget, the first by the account's current key. */
function checkLeanProofs(proofs: ProofFrame[], key: Hex) {
  for (const f of proofs) {
    const claim = decodeClaim(f.data);
    const lean = lower(f.target) === LEANSPHINCS_VERIFIER && size(claim.key) === 40 && size(claim.msg) === 40 && isZero(claim.msg);
    if (!lean || f.execution !== LEANSPHINCS_PROOF_GAS) throw Error("every proof but the sponsor's must be a leanSPHINCS proof of the signing hash");
  }
  if (lower(decodeClaim(proofs[0].data).key) !== key) throw Error("the first proof is not by the account's current key");
}

/** `[repay, calls...]` after the prefix. Returns what the repay moves, in USDC base units. */
function checkCalls(tx: HegotaTx, [repay, ...calls]: ProofFrame[], p: SponsorTerms): bigint {
  if (prefixExecution(tx) > MAX_VERIFY_GAS) throw Error("validation prefix over the mempool cap");
  if (!repay || repay.mode !== 2 || repay.flags !== 0 || lower(repay.target) !== lower(p.usdc) || repay.value !== 0n) throw Error("the first call must repay USDC");
  let amount: bigint;
  try {
    const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: repay.data });
    if (functionName !== "transfer") throw Error();
    amount = args[1] as bigint;
  } catch {
    throw Error("the first call must repay USDC to the sponsor");
  }
  if (repay.data.toLowerCase() !== erc20TransferData(p.sponsor, amount)) throw Error("the first call must repay USDC to the sponsor");
  // A repay that runs out of gas halts alone: a failed SENDER frame does not void the transaction, so the calls would
  // still run on the sponsor's ETH. The first call cannot be undone by a later one: it sits outside any batch, and the
  // frame before it carries no batch flag.
  if (repay.execution < REPAY_GAS.execution || repay.state < REPAY_GAS.state) throw Error("the repay frame has less gas than a USDC transfer needs");

  if (!calls.length) throw Error("nothing to sponsor");
  for (const c of calls) {
    if (c.mode !== 2) throw Error("only the account's own calls may follow the repay");
    if (c.flags !== 0 && c.flags !== 4) throw Error("calls may only carry the atomic batch flag");
    if (lower(c.target) === lower(p.sponsor)) throw Error("calls may not touch the sponsor");
  }
  if (calls[calls.length - 1].flags !== 0) throw Error("the last call cannot open a batch");
  return amount;
}

/** The expensive check, last: every one of the account's `count` proofs verifies. */
function checkSigned(tx: HegotaTx, count: number) {
  const valid = verifyHegota(tx);
  for (let i = 0; i < count; i++) if (!valid[i]) throw Error("a leanSPHINCS proof does not verify");
}

/**
 * Pure policy for a transaction the sponsor is asked to co-sign. It must be exactly
 * `[lean proof (current key), lean proof (new key)?, secp proof (sponsor), only_verify, pay, repay, calls...]`, every
 * lean proof must verify, and the sender must run account v3 with that key. Throws a reason fit for the API response.
 * The API adds what needs the chain: the nonce, the account's USDC, the sponsor's ETH and the daily cap.
 */
export function checkSponsoredV3(tx: HegotaTx, p: SponsorPolicyV3): Sponsorable {
  const key = checkSender(tx, p);
  const f = tx.frames;
  const proofs = f.findIndex((x) => x.mode !== 3);
  if (proofs < 2 || proofs > 2 + MAX_EXTRA_PROOFS) throw Error("expected the account's proof, at most one more, then the sponsor's");
  checkLeanProofs(f.slice(0, proofs - 1), key);
  const secp = decodeClaim(f[proofs - 1].data);
  if (
    lower(f[proofs - 1].target) !== SECP256K1_VERIFIER ||
    lower(secp.key) !== pad(p.sponsor.toLowerCase() as Address, { size: 32 }) ||
    size(secp.msg) !== 32 ||
    !isZero(secp.msg) ||
    f[proofs - 1].execution !== SECP256K1_PROOF_GAS
  )
    throw Error("missing the sponsor's secp256k1 proof frame");

  const [onlyVerify, pay, ...calls] = f.slice(proofs);
  if (!onlyVerify || onlyVerify.mode !== 1 || onlyVerify.flags !== 2 || !ofSender(onlyVerify, tx) || !noData(onlyVerify))
    throw Error("the account must approve execution only, right after the proofs");
  if (!pay || pay.mode !== 1 || pay.flags !== 1 || lower(pay.target) !== lower(p.sponsor) || !noData(pay))
    throw Error("the sponsor's pay frame must follow the account's");
  const repay = checkCalls(tx, calls, p);
  if (repay < repayUsdc(tx.maxFee, p.usdcPerEth)) throw Error("repay below the maximum fee");
  checkSigned(tx, proofs - 1);
  return { account: tx.sender.toLowerCase() as Address, repay, digest: sigHash(tx) };
}

export interface Fundable {
  account: Address;
  /** Test USDC base units the transaction repays. */
  repay: bigint;
  /** ETH the account's calls send to other addresses. */
  value: bigint;
  /** ETH the account lacks to pay for it at the balance given, 0 if it can already. */
  topUp: bigint;
}

/**
 * Pure policy for a transaction the gas station is asked to fund. It must be exactly
 * `[lean proof (current key), lean proof (new key)?, self_verify, repay, calls...]`, signed and ready to send, by account
 * v3's current key at its current nonce, and its repay must cover the ETH the account lacks. The proof is what
 * authenticates the request. Throws `StaleTransaction` when only a rebuilt transaction can work.
 */
export function checkStationV3(tx: HegotaTx, p: StationPolicyV3): Fundable {
  if (tx.nonce !== p.nonce) throw new StaleTransaction(`stale nonce: the account is at ${p.nonce}, the transaction uses ${tx.nonce}`);
  const key = checkSender(tx, p);
  const f = tx.frames;
  const proofs = f.findIndex((x) => x.mode !== 3);
  if (proofs < 1 || proofs > 1 + MAX_EXTRA_PROOFS) throw Error("expected the account's proof and at most one more");
  checkLeanProofs(f.slice(0, proofs), key);
  const [verify, ...calls] = f.slice(proofs);
  if (verify.mode !== 1 || verify.flags !== 3 || !ofSender(verify, tx) || !noData(verify)) throw Error("the account must approve execution and payment, right after the proofs");
  const repay = checkCalls(tx, calls, p);
  checkSigned(tx, proofs);

  const value = valueOut(tx);
  if (value > p.balance) throw new StaleTransaction("the account holds less test ETH than this transaction sends");
  const topUp = stationTopUp(tx.maxFee, value, p.balance);
  if (topUp && repay < repayUsdc(topUp + p.topUpFeeWei, p.usdcPerEth)) throw new StaleTransaction("the repay does not cover the test ETH this account needs now");
  if (topUp && repay > p.usdcBalance) throw new StaleTransaction("the account holds less test USDC than the repay");
  return { account: tx.sender.toLowerCase() as Address, repay, value, topUp };
}
