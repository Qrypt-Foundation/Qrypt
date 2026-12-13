import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { unsignedSecp256k1 } from "./eoa.js";
import { Flag, Mode, Scheme, bytesToHex, encodeTx, frame, hexToBytes, sigHash, txHash, withMaxFee, type FrameTx } from "./tx.js";

export interface FrameGas {
  execution: bigint;
  state: bigint;
}

/**
 * Execution limits per frame. Daisugi does not meter state gas separately (receipts report 0), so storage writes and
 * code deposit are paid from execution gas. The two VERIFY limits plus signature costs (100 + 2,800) must stay under the
 * public mempool's 500k `FrameTxMaxVerifyGas`; the Falcon frame uses about 365k (295k verify, 67k reading the key).
 */
export const defaultGas = {
  falconVerify: 420_000n,
  sponsorVerify: 10_000n,
  repay: { execution: 80_000n, state: 0n } as FrameGas,
  call: { execution: 300_000n, state: 0n } as FrameGas,
  transfer: { execution: 80_000n, state: 0n } as FrameGas,
};

export const FALCON_SIG_BYTES = 1064;

/** One SENDER frame: the account calls `to` with `data` and `value`. */
export interface Call {
  to: Address;
  data?: Hex;
  value?: bigint;
  label: string;
  gas?: FrameGas;
}

export interface FrameLabel {
  mode: "VERIFY" | "SENDER";
  label: string;
}

export interface WalletTxParams {
  chainId: bigint;
  account: Address;
  /** The EOA that pays gas in ETH and is repaid in USDC; it co-signs after checking the repayment. */
  sponsor: Address;
  usdc: Address;
  calls: Call[];
  nonce: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas?: bigint;
  /** USDC base units per 1 ETH, the sponsor's published rate. */
  usdcPerEth: bigint;
  /** Pays this many USDC base units instead of the quote; used to show the sponsor refusing an underpayment. */
  feeOverride?: bigint;
  /** Run the calls as one EIP-8141 atomic batch. The repayment stays outside it, so the sponsor is repaid either way. */
  atomic?: boolean;
}

export interface UnsignedWalletTx {
  tx: FrameTx;
  /** USDC base units repaid to the sponsor. */
  fee: bigint;
  frames: FrameLabel[];
}

export const erc20Transfer = (to: Address, amount: bigint): Hex =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });

/** USDC owed for a transaction whose payer may be charged up to `maxFeeWei`. */
export const quoteUsdc = (maxFeeWei: bigint, usdcPerEth: bigint) => (maxFeeWei * usdcPerEth + 10n ** 18n - 1n) / 10n ** 18n;

/**
 * Frames: the account's Falcon check approving execution, the sponsor's default-code check approving payment, the
 * USDC repayment to the sponsor, then one SENDER frame per call.
 *
 * Signatures: index 0 is the Falcon signature (ARBITRARY, read by the account), index 1 the sponsor's secp256k1
 * signature (the default code of a payment-only VERIFY frame reads index 1). Both sign the canonical signature hash, which
 * elides both entries' bytes, so the account and the sponsor sign independently.
 */
export function buildWalletTx(p: WalletTxParams): UnsignedWalletTx {
  if (p.calls.length === 0) throw new Error("a wallet transaction needs at least one call");
  const build = (fee: bigint): FrameTx =>
    withMaxFee(
      {
        chainId: p.chainId,
        nonceKeys: [],
        nonce: p.nonce,
        sender: p.account,
        frames: [
          frame(Mode.VERIFY, { target: null, execution: defaultGas.falconVerify, flags: Flag.EXECUTION }),
          frame(Mode.VERIFY, { target: p.sponsor, execution: defaultGas.sponsorVerify, flags: Flag.PAYMENT }),
          frame(Mode.SENDER, { target: p.usdc, ...defaultGas.repay, data: erc20Transfer(p.sponsor, fee) }),
          ...p.calls.map((c, i) =>
            frame(Mode.SENDER, {
              target: c.to,
              ...(c.gas ?? defaultGas.call),
              value: c.value ?? 0n,
              data: c.data ?? "0x",
              // The flag joins a frame to the next one, so it goes on every call but the last.
              flags: p.atomic && i < p.calls.length - 1 ? Flag.ATOMIC_BATCH : 0,
            }),
          ),
        ],
        signatures: [{ scheme: Scheme.ARBITRARY, signer: null, msg: null, signature: `0x${"00".repeat(FALCON_SIG_BYTES)}` }, unsignedSecp256k1(p.sponsor)],
        fees: { maxFee: 0n, maxPriorityFeePerGas: p.maxPriorityFeePerGas ?? 1_000_000_000n },
      },
      p.maxFeePerGas,
    );
  const fee = p.feeOverride ?? quoteUsdc(build(0n).fees.maxFee, p.usdcPerEth);
  const frames: FrameLabel[] = [
    { mode: "VERIFY", label: "Falcon signature check" },
    { mode: "VERIFY", label: "Gas sponsor" },
    { mode: "SENDER", label: "Repay gas in USDC" },
    ...p.calls.map((c) => ({ mode: "SENDER" as const, label: c.label })),
  ];
  return { tx: build(fee), fee, frames };
}

export interface QPayParams extends Omit<WalletTxParams, "calls"> {
  recipient: Address;
  amount: bigint;
}

/** One USDC transfer. */
export const buildQPayTx = ({ recipient, amount, ...p }: QPayParams): UnsignedWalletTx =>
  buildWalletTx({ ...p, calls: [{ to: p.usdc, data: erc20Transfer(recipient, amount), label: "Payment", gas: defaultGas.transfer }] });

export type FalconSign = (digest: Uint8Array) => Promise<Uint8Array> | Uint8Array;

export async function signFalcon(tx: FrameTx, sign: FalconSign): Promise<FrameTx> {
  const sig = await sign(hexToBytes(sigHash(tx)));
  if (sig.length !== FALCON_SIG_BYTES) throw new Error(`Falcon signature is ${sig.length} bytes, want ${FALCON_SIG_BYTES}`);
  return { ...tx, signatures: tx.signatures.map((s, i) => (i === 0 ? { ...s, signature: bytesToHex(sig) } : s)) };
}

export const withSponsorSignature = (tx: FrameTx, signature: Hex): FrameTx => ({
  ...tx,
  signatures: tx.signatures.map((s, i) => (i === 1 ? { ...s, signature } : s)),
});

export const rawTx = encodeTx;
export const frameTxHash = txHash;
export const frameSigHash = sigHash;

/** Asks the gas sponsor to co-sign a Falcon-signed wallet transaction; resolves to its secp256k1 signature. */
export type Cosign = (tx: FrameTx) => Promise<Hex>;

/** Falcon-signs `tx`, then gets the sponsor's signature over the same digest: the transaction is then ready to send. */
export async function signAndSponsor(tx: FrameTx, sign: FalconSign, cosign: Cosign): Promise<FrameTx> {
  const signed = await signFalcon(tx, sign);
  return withSponsorSignature(signed, await cosign(signed));
}
