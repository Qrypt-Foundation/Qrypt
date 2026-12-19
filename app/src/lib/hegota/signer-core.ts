import { concat, toHex, hexToBytes, type Hex } from "viem"
import {
  LEANSPHINCS_VERIFIER,
  LeanSphincs,
  leansphincsVerifier,
  signDigest,
} from "../../../../packages/lean/hegota/protocol"
import {
  encodeClaim,
  hegotaHashes,
  type HegotaTx,
} from "../../../../packages/protocol/src/hegota"
import { signHegota } from "../../../../packages/protocol/src/hegota-sign"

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
    if (data.tx) {
      const tx = signHegota(data.tx, signer)
      const mine = hegotaHashes(tx).claims.filter(
        (c) => c.verifier === LEANSPHINCS_VERIFIER && c.key === pk
      )
      if (!mine.length || !mine.every((c) => leansphincsVerifier(c.verifierInput)))
        throw Error()
      return { pk, tx }
    }
    if (data.digest) {
      const signature = signDigest(signer, data.digest)
      if (!leansphincsVerifier(concat([encodeClaim({ key: pk, msg: data.digest }), signature])))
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
