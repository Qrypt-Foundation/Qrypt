import { slice, type Hex } from "viem"
import { TX_HASH_IS_SIG_HASH } from "../../../../packages/protocol/src/hegota"
import type { Finding, Inspected, Revision } from "./decode"
import data from "./vectors.json"

export interface Vector {
  id: string
  revision: Revision
  label: string
  description: string
  raw: Hex
  /** Daisugi pins its transaction hash. Hegotá pins both hashes; which one names the transaction is the codec's choice. */
  expected: { txHash?: Hex; sigHash40?: Hex; fullHash?: Hex }
  source: string
}

export const VECTORS = data as Vector[]

/** Compares a decoded vector with the hashes pinned beside it. */
export function checkVector(v: Vector, tx: Inspected): Finding {
  const got = (label: string) => tx.hashes.find((h) => h.label === label)?.value
  const { sigHash40, fullHash } = v.expected
  const txHash = v.expected.txHash ?? (TX_HASH_IS_SIG_HASH ? sigHash40 && slice(sigHash40, 0, 32) : fullHash)
  const pairs: [string, Hex | undefined, Hex | undefined][] = [
    ["Transaction hash", txHash, got("Transaction hash")],
    ["Signature hash (40 bytes)", v.expected.sigHash40, got("Signature hash (40 bytes)")],
    ["Full hash", v.expected.fullHash, got("Full hash")],
  ]
  const checked = pairs.filter(([, want]) => want)
  const bad = checked.filter(([, want, have]) => want?.toLowerCase() !== have?.toLowerCase())
  return bad.length
    ? {
        title: "Pinned hashes do not match",
        detail: `${bad.map(([l]) => l).join(", ")} differ from ${v.source}.`,
        source: "derived",
        tone: "bad",
      }
    : {
        title: `Matches ${checked.length} pinned hash${checked.length === 1 ? "" : "es"}`,
        detail: `${checked.map(([l]) => l).join(", ")} equal ${v.source}.`,
        source: "derived",
        tone: "good",
      }
}
