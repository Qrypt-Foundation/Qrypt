import { concat, keccak256, toHex, hexToBytes, type Hex } from "viem"
import {
  LEANSPHINCS_VERIFIER,
  LeanSphincs,
  leansphincsVerifier,
  signDigest,
  signHegota,
} from "../../../../packages/lean/hegota/protocol"
import {
  hegotaHashes,
  type HegotaTx,
} from "../../../../packages/protocol/src/hegota"

export type SignerJob = { seed: Hex; tx?: HegotaTx; digest?: Hex }
export type SignerResult =
  | { pk: Hex; tx?: HegotaTx; signature?: Hex }
  | { error: string }

/** Derives the key and signs one job. A proof is returned only after the verifier accepts it. */
export function runSigner(data: SignerJob): SignerResult {
  const seed = hexToBytes(data.seed)
  try {
    const signer = new LeanSphincs(seed)
    const pk = toHex(signer.publicKey)
    const key = keccak256(pk)
    if (data.tx) {
      const tx = signHegota(data.tx, signer)
      const targets = tx.frames
        .filter((f) => f.mode === 3)
        .map((f) => f.target?.toLowerCase())
      const mine = hegotaHashes(tx).claims.filter(
        (c, i) =>
          targets[i] === LEANSPHINCS_VERIFIER && c.key.toLowerCase() === key
      )
      if (
        !mine.length ||
        !mine.every((c) =>
          leansphincsVerifier(concat([c.key, c.message, c.proof]))
        )
      )
        throw Error()
      return { pk, tx }
    }
    if (data.digest) {
      const signature = signDigest(signer, data.digest)
      if (!leansphincsVerifier(concat([key, data.digest, pk, signature])))
        throw Error()
      return { pk, signature }
    }
    return { pk }
  } catch {
    return { error: "Local Hegotá proof failed." }
  } finally {
    seed.fill(0)
  }
}
