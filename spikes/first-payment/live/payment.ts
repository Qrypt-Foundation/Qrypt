import { encodeFunctionData, parseAbi, toHex, type Address } from "viem"
import { create2Frame, Flag, frame, Mode, Scheme, withMaxFee } from "@qpay/frametx"
import { SIG_SIZE } from "../lean/src/leansphincs.ts"
import { chainId, type Wallet } from "./profile.ts"

export const paymentAmount = { lean: 10n ** 16n, falcon: 10n ** 15n }
export function payment(w: Wallet, target: Address, nonce: bigint, base: bigint, tip: bigint) {
  if (target === w.address || nonce < 0n || base < 0n || tip < 0n) throw Error("Invalid payment")
  const lean = w.profile === "lean"
  const create = lean
    ? frame(Mode.DEFAULT, {
        target: w.factory,
        execution: 80_000n,
        state: 450_000n,
        data: encodeFunctionData({
          abi: parseAbi(["function createAccount(bytes32 key, bytes32 salt)"]),
          args: [w.pk, w.salt],
        }),
      })
    : { ...create2Frame(w.salt, w.bytecode, 155_000n), mode: Mode.DEFAULT }
  const tx = withMaxFee(
    {
      sender: w.address,
      chainId,
      nonce,
      nonceKeys: [],
      fees: { maxFee: 0n, maxPriorityFeePerGas: tip },
      signatures: [
        {
          scheme: Scheme.ARBITRARY,
          signer: null,
          msg: null,
          signature: toHex(new Uint8Array(lean ? SIG_SIZE : 1064)),
        },
      ],
      frames: [
        ...(nonce === 0n ? [create] : []),
        frame(Mode.VERIFY, {
          target: lean ? w.address : null,
          execution: lean ? 100_000n : 340_000n,
          flags: Flag.EXECUTION_AND_PAYMENT,
          data: lean ? "0x" : w.pk,
        }),
        frame(Mode.SENDER, { target, execution: 80_000n, value: paymentAmount[w.profile] }),
      ],
    },
    base * 2n + tip + 19_000_000n,
  )
  if (tx.fees.maxFee > 10n ** 14n) throw Error("Fee exceeds 0.0001 test ETH ceiling")
  return tx
}
