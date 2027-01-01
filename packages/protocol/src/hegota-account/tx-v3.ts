// Frame transactions for Qrypt account v3, in the public mempool's recognized shapes. Browser-safe: viem and the offline
// codec only. No RPC, keys, signing or broadcast.
import { encodeFunctionData, erc20Abi, isAddress, isHex, size, toHex, type Address, type Hex } from "viem";
import {
  ENVELOPE,
  LEANSPHINCS_PROOF_GAS,
  SECP256K1_PROOF_GAS,
  maxGas,
  leanProofFrame,
  secpProofFrame,
  senderTarget,
  type Envelope,
  type HegotaTx,
  type ProofFrame,
} from "../hegota.js";
import { hegotaFixture } from "../profiles.js";
import { KEY_BYTES, approveHashCalldata, rotateCalldata } from "./v3.js";

/** EIP-8141 mempool rule 6: the validation prefix's `limits.execution`, proofs included, may not exceed this. */
export const MAX_VERIFY_GAS = 100_000n;
/** State gas for one fresh storage slot. */
export const STORAGE_SET_GAS = 97_920n;
const STORAGE_SET = STORAGE_SET_GAS;
const NEW_ACCOUNT = 183_600n;
/**
 * The tip per gas Qrypt pays, the wallet and the API's own EIP-1559 transactions alike. The devnet's base fee is a few wei,
 * so `2 x base fee + TIP_WEI` is nearly all of the price: 0.05 gwei.
 */
export const TIP_WEI = 50_000_000n;

/**
 * Frame budgets. Measured in the reference client (spikes/hegota-client/devnet1) with headroom; unused VERIFY and
 * SENDER gas is refunded, so headroom only raises the escrow. Proof frames are charged their whole budget.
 */
export const GAS_V3 = {
  proof: LEANSPHINCS_PROOF_GAS,
  secpProof: SECP256K1_PROOF_GAS,
  /** Measured 4,441: two cold SLOADs, HASCLAIM over 82 bytes, APPROVE. */
  verify: 10_000n,
  /** The sponsor EOA's default code: cold access to it, 3,000. */
  pay: 5_000n,
  /** Plain ETH: 3,000 to an address without code, a few hundred more to a v3 account. */
  send: 30_000n,
  /** NEW_ACCOUNT for a recipient that does not exist yet. Refunded otherwise. */
  sendState: NEW_ACCOUNT,
  /** MockUSDC `transfer` or `approve`. Other tokens cost more. */
  erc20: 60_000n,
  /** One fresh slot (a first balance or allowance). */
  erc20State: STORAGE_SET,
  /** Measured 22,108 with the slots warm from VERIFY. */
  rotate: 40_000n,
  /** Measured 13,570 and one fresh slot. */
  approveHash: 25_000n,
  approveHashState: STORAGE_SET,
  /** A call this module knows nothing about. */
  call: 200_000n,
  callState: 2n * STORAGE_SET,
} as const;

/** One SENDER frame. `to: null` targets the account itself (`rotate`, `approveHash`). Budgets default by shape. */
export interface CallV3 {
  to: Address | null;
  value: bigint;
  data: Hex;
  execution?: bigint;
  state?: bigint;
}

export interface SponsorTerms {
  /** The sponsor EOA: it pays gas (`sponsor`) or tops accounts up with ETH (`station`), and is repaid in test USDC. */
  sponsor: Address;
  usdc: Address;
  /** USDC base units per 1 ETH. */
  usdcPerEth: bigint;
}

/**
 * Who pays the gas.
 * - `self`: the account, in ETH. `[proof, self_verify, calls]`.
 * - `sponsor`: the sponsor EOA's `pay` frame, repaid in USDC. `[proof, secp proof, only_verify, pay, repay, calls]`.
 * - `station`: the account, in its own ETH and a top-up from the sponsor for the part it lacks, repaid in USDC.
 *   `[proof, self_verify, repay, calls]`.
 */
export type PaymentV3 = { kind: "self" } | ({ kind: "sponsor" } & SponsorTerms) | ({ kind: "station" } & StationTerms);

export interface StationTerms extends SponsorTerms {
  /** The account's ETH balance now, in wei. */
  balance: bigint;
  /** What the sponsor's own transfer costs, a flat amount the account also repays. */
  topUpFeeWei: bigint;
}

export interface BuildV3Params {
  /** The transaction rules to build for. The active network's by default. */
  envelope?: Envelope;
  chainId: bigint;
  account: Address;
  /** The account's current 40-byte leanSPHINCS key, as `signer()` returns it. */
  publicKey: Hex;
  /** `eth_getTransactionCount(account)`. 1 right after onboarding deployed it. */
  nonce: bigint;
  /** SENDER frames, in order. At least one. */
  calls: CallV3[];
  /** All calls succeed or none take effect (ATOMIC_BATCH on all but the last). A repay stays outside the batch. */
  atomic?: boolean;
  /** `maxFee = maxFeePerGas x maxGas(tx)`. The tip defaults to `maxFeePerGas`. */
  fees: { maxFeePerGas: bigint; priorityFeePerGas?: bigint };
  payment: PaymentV3;
  /** More 40-byte keys that sign the transaction, such as a rotation's new key. */
  extraProofs?: Hex[];
}

export interface BuiltV3 {
  /** Unsigned: zero proofs. Sign with `signHegota` once per lean key, then `fillSecpProof` for a sponsor. */
  tx: HegotaTx;
  /** Test USDC base units the repay frame moves to the sponsor, 0 for `self`. */
  repay: bigint;
  /** ETH the gas station must send before the account can pay for this, in wei. 0 for `self` and `sponsor`. */
  topUp: bigint;
}

const lower = (a: Address) => a.toLowerCase() as Address;
const same = (a: Address | null | undefined, b: Address | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function key40(pk: Hex): Hex {
  if (!isHex(pk) || size(pk) !== KEY_BYTES || BigInt(pk) === 0n) throw Error("Expected a 40-byte leanSPHINCS public key.");
  return pk.toLowerCase() as Hex;
}
function address(a: Address, what: string): Address {
  if (!isAddress(a, { strict: false }) || BigInt(a) === 0n) throw Error(`Expected a nonzero ${what} address.`);
  return lower(a);
}

/** Wei in USDC at the fixed rate, rounded up. Unused gas is not refunded in USDC. */
export const repayUsdc = (wei: bigint, usdcPerEth: bigint) => (wei * usdcPerEth + 10n ** 18n - 1n) / 10n ** 18n;

/** ETH the calls send to other addresses. What an account sends itself never leaves it. */
export const valueOut = (tx: Pick<HegotaTx, "sender" | "frames">): bigint =>
  tx.frames.reduce((s, f) => (f.target === null || same(f.target, tx.sender) ? s : s + f.value), 0n);

/** What the gas station sends an account holding `balance`, which covers at least `value`: the part of the maximum fee it lacks. */
export const stationTopUp = (maxFee: bigint, value: bigint, balance: bigint): bigint =>
  maxFee + value > balance ? maxFee + value - balance : 0n;

export const erc20TransferData = (to: Address, amount: bigint): Hex =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [lower(to), amount] });

/**
 * The repay: a SENDER frame `usdc.transfer(sponsor, amount)` with no flags, first after the prefix. Its budgets are the
 * ones the sponsor policy requires at least, so a repay starved of gas (it would halt, and the calls after it still run)
 * is never co-signed.
 */
export const REPAY_GAS = { execution: GAS_V3.erc20, state: GAS_V3.erc20State } as const;
export const repayFrameV3 = (terms: Pick<SponsorTerms, "sponsor" | "usdc">, amount: bigint): ProofFrame => ({
  mode: 2,
  flags: 0,
  target: lower(terms.usdc),
  ...REPAY_GAS,
  value: 0n,
  data: erc20TransferData(terms.sponsor, amount),
});

export const paymentCall = (to: Address, value: bigint): CallV3 => ({ to: lower(to), value, data: "0x", execution: GAS_V3.send, state: GAS_V3.sendState });

export const erc20TransferCall = (token: Address, to: Address, amount: bigint): CallV3 => ({
  to: lower(token),
  value: 0n,
  data: erc20TransferData(to, amount),
  execution: GAS_V3.erc20,
  state: GAS_V3.erc20State,
});

export const erc20ApproveCall = (token: Address, spender: Address, amount: bigint): CallV3 => ({
  to: lower(token),
  value: 0n,
  data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [lower(spender), amount] }),
  execution: GAS_V3.erc20,
  state: GAS_V3.erc20State,
});

/** Onchain message approval: afterwards `isValidSignature(hash, *)` returns the ERC-1271 magic value. */
export const approveHashCall = (hash: Hex): CallV3 => ({
  to: null,
  value: 0n,
  data: approveHashCalldata(hash),
  execution: GAS_V3.approveHash,
  state: GAS_V3.approveHashState,
});

/**
 * Rotate to `newPk`. `rotate` requires the new key's proof over the same signing hash, so spread both fields into
 * `buildV3` and sign with the current key and the new key (`signHegota` twice).
 */
export function rotationCallsV3(newPk: Hex): { calls: CallV3[]; extraProofs: Hex[] } {
  const pk = key40(newPk);
  return { calls: [{ to: null, value: 0n, data: rotateCalldata(pk), execution: GAS_V3.rotate, state: 0n }], extraProofs: [pk] };
}

export interface SweepAssets {
  eth: bigint;
  tokens: { token: Address; amount: bigint }[];
}

/**
 * Replace recovery phrase: every token, then the ETH, to `to`. Build with `atomic: true`. Zero amounts are skipped. List
 * each token once: two transfers of one whole balance make the second revert and the batch with it (`buildSweepV3` merges).
 */
export function sweepCalls(to: Address, assets: SweepAssets): CallV3[] {
  const dest = address(to, "destination");
  const calls = [
    ...assets.tokens.filter((t) => t.amount > 0n).map((t) => erc20TransferCall(t.token, dest, t.amount)),
    ...(assets.eth > 0n ? [paymentCall(dest, assets.eth)] : []),
  ];
  if (!calls.length) throw Error("There is nothing to move.");
  return calls;
}

const verifyFrame = (flags: 1 | 2 | 3, target: Address | null, execution: bigint): ProofFrame => ({
  mode: 1,
  flags,
  target,
  execution,
  state: 0n,
  value: 0n,
  data: "0x",
});
const zeroSignature = toHex(new Uint8Array(hegotaFixture.signatureBytes));

function frames(p: BuildV3Params, account: Address, repay: bigint): ProofFrame[] {
  const self = senderTarget(p.envelope ?? ENVELOPE, account);
  const pay = p.payment;
  const proofs = [p.publicKey, ...(p.extraProofs ?? [])].map((pk) => ({ ...leanProofFrame(key40(pk), zeroSignature), execution: GAS_V3.proof }));
  const prefix =
    pay.kind === "sponsor"
      ? [...proofs, secpProofFrame(lower(pay.sponsor)), verifyFrame(2, self, GAS_V3.verify), verifyFrame(1, lower(pay.sponsor), GAS_V3.pay)]
      : [...proofs, verifyFrame(3, self, GAS_V3.verify)];
  const repayFrame: ProofFrame[] = pay.kind === "self" ? [] : [repayFrameV3(pay, repay)];
  const calls = p.calls.map((c, i): ProofFrame => {
    const plain = c.data === "0x";
    return {
      mode: 2,
      flags: p.atomic && i < p.calls.length - 1 ? 4 : 0,
      target: c.to === null || same(c.to, account) ? self : lower(c.to),
      execution: c.execution ?? (plain ? GAS_V3.send : GAS_V3.call),
      state: c.state ?? (plain ? GAS_V3.sendState : GAS_V3.callState),
      value: c.value,
      data: c.data.toLowerCase() as Hex,
    };
  });
  return [...prefix, ...repayFrame, ...calls];
}

/** Sum of `limits.execution` up to and including the frame that sets the payer: what `MAX_VERIFY_GAS` caps. */
export function prefixExecution(tx: HegotaTx): bigint {
  const payer = tx.frames.findIndex((f) => f.mode === 1 && (f.flags & 1) === 1);
  return tx.frames.slice(0, payer + 1).reduce((s, f) => s + f.execution, 0n);
}

/**
 * The largest number as many bytes long as `n`. Calldata is priced by its nonzero bytes, so a transaction priced with this
 * in place of an amount costs at least as much as with any amount up to `n`. That breaks the circle in which the repay
 * depends on the maximum fee and the fee on the repay's bytes: the fee is fixed first, then the amounts, exactly.
 */
const widest = (n: bigint) => (1n << BigInt(8 * size(toHex(n)))) - 1n;
const WIDEST_REPAY = (1n << 64n) - 1n;

/** What the sponsor puts up for a transaction, and the USDC that repays it. */
function owed(payment: PaymentV3, maxFee: bigint, value: bigint): { topUp: bigint; repay: bigint } {
  if (payment.kind === "self") return { topUp: 0n, repay: 0n };
  if (payment.kind === "sponsor") return { topUp: 0n, repay: repayUsdc(maxFee, payment.usdcPerEth) };
  const topUp = stationTopUp(maxFee, value, payment.balance);
  return { topUp, repay: repayUsdc(topUp + payment.topUpFeeWei, payment.usdcPerEth) };
}

/** The unsigned transaction, the USDC it repays and the top-up it needs first. */
export function buildV3(p: BuildV3Params): BuiltV3 {
  const maxFee = priceV3(p);
  const value = valueOut(draft(p, 0n, 0n));
  // The station pays network fees, never the payment, so no top-up would make this one work.
  if (p.payment.kind === "station" && value > p.payment.balance) throw Error("Not enough test ETH for this amount.");
  const { topUp, repay } = owed(p.payment, maxFee, value);
  return { tx: draft(p, repay, maxFee), repay, topUp };
}

/** The maximum fee in wei, whatever the repay turns out to be. */
const priceV3 = (p: BuildV3Params): bigint => p.fees.maxFeePerGas * maxGas(draft(p, WIDEST_REPAY, 0n));

function draft(p: BuildV3Params, repay: bigint, maxFee: bigint): HegotaTx {
  const account = address(p.account, "account");
  key40(p.publicKey);
  if (p.chainId <= 0n || p.chainId >= 1n << 64n) throw Error("Expected a chain ID.");
  if (p.nonce < 0n) throw Error("Expected a nonce.");
  if (!p.calls.length) throw Error("Expected at least one call.");
  for (const c of p.calls) {
    if (c.to !== null && !isAddress(c.to, { strict: false })) throw Error("Invalid call target.");
    if (c.to !== null && BigInt(c.to) === 0n) throw Error("Call a nonzero address.");
    if (c.value < 0n || !isHex(c.data) || (c.execution ?? 1n) <= 0n || (c.state ?? 0n) < 0n) throw Error("Invalid call.");
  }
  if (p.payment.kind !== "self") {
    address(p.payment.usdc, "USDC");
    if (same(address(p.payment.sponsor, "sponsor"), account)) throw Error("The sponsor cannot be the account.");
    if (p.payment.usdcPerEth <= 0n) throw Error("Expected a USDC rate.");
  }
  if (p.payment.kind === "station" && (p.payment.balance < 0n || p.payment.topUpFeeWei < 0n)) throw Error("Expected a balance and a top-up fee of zero or more.");
  const { maxFeePerGas } = p.fees;
  const tip = p.fees.priorityFeePerGas ?? maxFeePerGas;
  if (maxFeePerGas <= 0n) throw Error("Expected a positive max fee per gas.");
  if (tip < 0n || tip > maxFeePerGas) throw Error("The tip must be between zero and the max fee per gas.");
  const tx: HegotaTx = {
    revision: p.envelope ?? ENVELOPE,
    chainId: p.chainId,
    nonce: p.nonce,
    sender: account,
    frames: frames(p, account, repay),
    maxFee,
    priorityFee: tip,
    blobs: [],
  };
  if (tx.frames.length > 64) throw Error("Too many calls for one transaction.");
  if (prefixExecution(tx) > MAX_VERIFY_GAS) throw Error("Too many proofs for the public mempool.");
  return tx;
}

/** Worst-case wei leaving each party: values, plus the fee escrow for whoever pays it. */
export function maxCostV3(tx: HegotaTx): { account: bigint; sponsor: bigint } {
  const values = tx.frames.reduce((s, f) => s + f.value, 0n);
  const sponsored = tx.frames.some((f) => f.mode === 1 && f.flags === 1);
  return sponsored ? { account: values, sponsor: tx.maxFee } : { account: values + tx.maxFee, sponsor: 0n };
}

export interface SweepV3 extends BuiltV3 {
  /** What the sweep moves, after the repay (USDC) or the fee (ETH, when the account pays) came off. */
  moved: SweepAssets;
}

/** One entry per token (addresses compared case-insensitively), amounts summed, zero amounts dropped. */
function mergeTokens(tokens: SweepAssets["tokens"]): SweepAssets["tokens"] {
  const merged = new Map<string, { token: Address; amount: bigint }>();
  for (const t of tokens) {
    if (t.amount < 0n) throw Error("Expected token amounts of zero or more.");
    const token = address(t.token, "token");
    merged.set(token, { token, amount: (merged.get(token)?.amount ?? 0n) + t.amount });
  }
  return [...merged.values()].filter((t) => t.amount > 0n);
}

/**
 * Replace recovery phrase: move `held` (ETH and every token, USDC included) from the account to `to` in one atomic
 * batch. The repay comes out of the USDC. The maximum fee comes out of the ETH for `self`; for `station` all the ETH moves
 * and the top-up is the whole maximum fee. The account ends with none of these tokens. When the account pays (`self`,
 * `station`) it keeps the part of the maximum fee that the transaction does not use, refunded in ETH. Throws when the
 * assets cannot cover the fee, or when nothing would be left to move after it.
 */
export function buildSweepV3(p: Omit<BuildV3Params, "calls" | "atomic">, to: Address, held: SweepAssets): SweepV3 {
  if (held.eth < 0n) throw Error("Expected an ETH balance of zero or more.");
  const { payment } = p;
  if (payment.kind === "station" && payment.balance !== held.eth) throw Error("A sweep through the gas station moves the account's whole ETH balance.");
  const tokens = mergeTokens(held.tokens);
  const self = payment.kind === "self";
  const usdc = self ? undefined : address(payment.usdc, "USDC");
  /** The asset the fee or the repay comes out of. */
  const paying = self ? held.eth : (tokens.find((t) => t.token === usdc)?.amount ?? 0n);
  const moving = (amount: bigint): SweepAssets =>
    self ? { eth: amount, tokens } : { eth: held.eth, tokens: tokens.map((t) => (t.token === usdc ? { ...t, amount } : t)).filter((t) => t.amount > 0n) };
  const plan = (moved: SweepAssets): BuildV3Params => ({ ...p, calls: sweepCalls(to, moved), atomic: true });

  let left = 0n;
  // First with a transfer of what is left of that asset, then, if nothing is, without one and so a lower fee.
  for (const transfer of [true, false]) {
    const priced = moving(transfer ? widest(paying) : 0n);
    if (!priced.eth && !priced.tokens.length) break;
    const maxFee = priceV3(plan(priced));
    const { topUp, repay } = owed(payment, maxFee, held.eth);
    left = paying - (self ? maxFee : repay);
    if (left < 0n || (transfer && !left)) continue;
    const moved = moving(transfer ? left : 0n);
    // Without a transfer, USDC too little to move goes to the sponsor with the repay.
    const paid = transfer || self ? repay : paying;
    return { tx: draft(plan(moved), paid, maxFee), repay: paid, topUp, moved };
  }
  throw Error(left ? "Not enough test ETH or test USDC to cover the network fee." : "Nothing would be left to move after the network fee.");
}
