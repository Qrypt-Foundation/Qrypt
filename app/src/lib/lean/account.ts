import { encodeFunctionData, parseAbi, concat, encodeAbiParameters, keccak256, toHex, type Address, type Hex } from "viem"
import {
  defaultGas,
  erc20Transfer,
  unsignedSecp256k1,
  quoteUsdc,
  type Call,
  create2Address,
  create2Frame,
  Flag,
  frame,
  Mode,
  Scheme,
  withMaxFee,
} from "@qpay/frametx"
import { daisugiLean as spec } from "../../../../packages/protocol/src/profiles"
import type { Mint, Payment, Swap } from "../wallet/intents"
import { rate, sponsor, usdc } from "./assets"
import artifact from "./account.json"

export const { chainId, genesis, faucet } = spec.network
export const profile = spec.id
if (keccak256(artifact.init as Hex) !== spec.accountTemplate) throw Error("Unsupported account template.")
export const verifier = artifact.verifier as Address
const salt = toHex(0, { size: 32 })

export function identity(original: Hex) {
  const init = concat([artifact.init as Hex, spec.publicKey(original)])
  return {
    original,
    init,
    address: create2Address(salt, init),
    runtime: concat([artifact.runtime as Hex, original]),
  }
}
export type Identity = ReturnType<typeof identity>
export type Intent = Mint | Payment | (Swap & { calls: Call[] }) | { kind: "rotate"; next: Hex }
export function build(id: Identity, nonce: bigint, intent: Intent, base: bigint) {
  if (intent.kind === "rotate" && (nonce === 0n || BigInt(intent.next) === 0n)) throw Error("Activate this account first.")
  if (intent.kind === "send" && (intent.value <= 0n || BigInt(intent.to) === 0n || BigInt(intent.to) === BigInt(id.address)))
    throw Error("Enter a positive amount and a different recipient.")
  const create = {
    ...create2Frame(salt, id.init, 152_400n),
    mode: Mode.DEFAULT,
  }
  const sponsored = intent.kind === "send" && intent.sponsored
  if (sponsored && !nonce) throw Error("Activate with test ETH before using the sponsor.")
  const calls: Call[] =
    intent.kind === "mint"
      ? [
          {
            to: intent.token.address,
            data: encodeFunctionData({
              abi: parseAbi(["function mint(address,uint256)"]),
              functionName: "mint",
              args: [id.address, intent.value],
            }),
            label: "Claim",
          },
        ]
      : intent.kind === "swap"
        ? intent.calls
        : intent.kind === "rotate"
          ? [{ to: id.address, data: concat(["0xf605d759", intent.next]), label: "Rotate" }]
          : intent.token
            ? [{ to: intent.token.address, data: erc20Transfer(intent.to, intent.value), label: "Transfer" }]
            : [{ to: intent.to, value: intent.value, label: "Send" }]
  const assemble = (fee: bigint) =>
    withMaxFee(
      {
        chainId,
        sender: id.address,
        nonceKeys: [],
        nonce,
        fees: { maxFee: 0n, maxPriorityFeePerGas: 1_000_000n },
        signatures: [
          {
            scheme: Scheme.ARBITRARY,
            signer: null,
            msg: null,
            signature: toHex(new Uint8Array(spec.signatureBytes)),
          },
          ...(sponsored ? [unsignedSecp256k1(sponsor)] : []),
        ],
        frames: [
          ...(nonce === 0n ? [create] : []),
          frame(Mode.VERIFY, {
            target: null,
            execution: 120_000n,
            flags: sponsored ? Flag.EXECUTION : Flag.EXECUTION_AND_PAYMENT,
          }),
          ...(sponsored
            ? [
                frame(Mode.VERIFY, { target: sponsor, execution: defaultGas.sponsorVerify, flags: Flag.PAYMENT }),
                frame(Mode.SENDER, { target: usdc.address, ...defaultGas.repay, data: erc20Transfer(sponsor, fee) }),
              ]
            : []),
          ...calls.map((c, i) =>
            frame(Mode.SENDER, {
              target: c.to,
              value: c.value ?? 0n,
              data: c.data ?? "0x",
              ...(c.gas ?? defaultGas.transfer),
              flags: i < calls.length - 1 ? Flag.ATOMIC_BATCH : 0,
            })
          ),
        ],
      },
      base * 2n + 20_000_000n
    )
  const initial = assemble(0n)
  const tx = sponsored ? assemble(quoteUsdc(initial.fees.maxFee, rate)) : initial
  if (tx.fees.maxFee > 100_000_000_000_000n) throw Error("Fee exceeds the devnet wallet limit.")
  return tx
}
export function appDigest(address: Address, digest: Hex) {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "bytes32" }],
      [artifact.tag as Hex, chainId, address, digest]
    )
  )
}
