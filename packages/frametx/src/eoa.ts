import { concat, numberToHex, pad, type Address, type Hex } from "viem";
import { privateKeyToAddress, sign } from "viem/accounts";
import { accountNonce, sendFrameTx, waitForReceipt } from "./rpc.js";
import { Flag, Mode, Scheme, frame, sigHash, withMaxFee, type Frame, type FrameTx } from "./tx.js";

/** Secp256k1 entry layout the node verifies: `yParity(1) || r(32) || s(32)`. */
export async function secp256k1Signature(digest: Hex, privateKey: Hex): Promise<Hex> {
  const { r, s, yParity } = await sign({ hash: digest, privateKey });
  return concat([numberToHex(yParity ?? 0, { size: 1 }), pad(r, { size: 32 }), pad(s, { size: 32 })]);
}

export const SECP256K1_SIG_BYTES = 65;

/** A placeholder of the right length: the signature hash commits to each canonical-hash entry's length. */
export const unsignedSecp256k1 = (signer: Address | null) => ({
  scheme: Scheme.SECP256K1,
  signer,
  msg: null,
  signature: `0x${"00".repeat(SECP256K1_SIG_BYTES)}` as Hex,
});

/**
 * An EOA's own transaction: a VERIFY frame its default code checks against the secp256k1 entry at index 0, then
 * `calls` as SENDER frames. The EOA pays its own gas. Used by deploy scripts and the onboarding operator.
 */
export async function sendEoaTx(
  rpcUrl: string,
  chainId: bigint,
  privateKey: Hex,
  calls: Omit<Frame, "mode">[],
  fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } = { maxFeePerGas: 20_000_000n, maxPriorityFeePerGas: 1_000_000n },
): Promise<{ hash: Hex; receipt: Awaited<ReturnType<typeof waitForReceipt>> }> {
  const sender = privateKeyToAddress(privateKey);
  const unsigned = withMaxFee(
    {
      chainId,
      nonceKeys: [],
      nonce: await accountNonce(rpcUrl, sender),
      sender,
      frames: [frame(Mode.VERIFY, { target: null, execution: 20_000n, flags: Flag.EXECUTION_AND_PAYMENT }), ...calls.map((c) => ({ ...c, mode: Mode.SENDER }))],
      signatures: [unsignedSecp256k1(null)],
      fees: { maxFee: 0n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas },
    } satisfies FrameTx,
    fees.maxFeePerGas,
  );
  const tx = { ...unsigned, signatures: [{ ...unsigned.signatures[0]!, signature: await secp256k1Signature(sigHash(unsigned), privateKey) }] };
  const hash = await sendFrameTx(rpcUrl, tx);
  return { hash, receipt: await waitForReceipt(rpcUrl, hash) };
}
