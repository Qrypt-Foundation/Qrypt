// Rebuilds a Daisugi frame transaction from node JSON. Pure, so scripts and the page share it.
import { encodeTx, type FrameTx, type Mode, type Scheme } from "@qpay/frametx"
import { getAddress, isAddress, isHex, keccak256, type Address, type Hex } from "viem"

export interface RpcFrame {
  mode: Hex
  flags: Hex
  target?: Address | null
  executionGas: Hex
  stateGas: Hex
  value: Hex
  data: Hex
}
export interface RpcSignature {
  scheme: Hex
  signer?: Address | null
  msg: Hex
  signature: Hex
}
export interface RpcFrameTx {
  type: Hex
  hash: Hex
  chainId: Hex
  nonce: Hex
  nonceKeys: Hex[]
  from: Address
  frames: RpcFrame[]
  signatures: RpcSignature[]
  maxFee: Hex
  maxPriorityFeePerGas: Hex
  blobVersionedHashes?: Hex[]
  blockNumber: Hex | null
  blockHash: Hex | null
}

const quantity = (v: unknown, field: string): bigint => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(v)) throw Error(`Node returned an invalid ${field}.`)
  return BigInt(v)
}
const bytes = (v: unknown, field: string): Hex => {
  if (typeof v !== "string" || !isHex(v) || v.length % 2) throw Error(`Node returned invalid ${field} bytes.`)
  return v.toLowerCase() as Hex
}
const address = (v: unknown): Address | null => {
  if (v === undefined || v === null || v === "0x") return null
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw Error("Node returned an invalid address.")
  return getAddress(v)
}

export function fromRpcJson(json: RpcFrameTx, maxFrames: number): FrameTx {
  if (!Array.isArray(json.frames) || !Array.isArray(json.signatures) || !Array.isArray(json.nonceKeys))
    throw Error("Node response is missing frame transaction fields.")
  if (json.frames.length > maxFrames) throw Error(`Transaction has ${json.frames.length} frames, over the ${maxFrames}-frame limit.`)
  if (json.blobVersionedHashes?.length) throw Error("Daisugi frame transactions with blobs are not supported.")
  const sender = address(json.from)
  if (!sender) throw Error("Node response has no sender.")
  return {
    chainId: quantity(json.chainId, "chain ID"),
    nonceKeys: json.nonceKeys.map((k) => quantity(k, "nonce key")),
    nonce: quantity(json.nonce, "nonce"),
    sender,
    frames: json.frames.map((f) => ({
      mode: Number(quantity(f.mode, "frame mode")) as Mode,
      flags: Number(quantity(f.flags, "frame flags")),
      target: address(f.target),
      limits: { execution: quantity(f.executionGas, "execution gas"), state: quantity(f.stateGas, "state gas") },
      value: quantity(f.value, "frame value"),
      data: bytes(f.data, "frame data"),
    })),
    signatures: json.signatures.map((s) => {
      const msg = bytes(s.msg, "signature message")
      return {
        scheme: Number(quantity(s.scheme, "signature scheme")) as Scheme,
        signer: address(s.signer),
        msg: msg === "0x" ? null : msg,
        signature: bytes(s.signature, "signature"),
      }
    }),
    fees: { maxFee: quantity(json.maxFee, "max fee"), maxPriorityFeePerGas: quantity(json.maxPriorityFeePerGas, "priority fee") },
  }
}

/** The raw envelope this JSON describes, and whether it hashes back to the hash the node reported. */
export function rebuild(json: RpcFrameTx, maxFrames: number) {
  const tx = fromRpcJson(json, maxFrames)
  const raw = encodeTx(tx)
  return { tx, raw, matches: keccak256(raw) === json.hash.toLowerCase() }
}
