import { toHex, hexToBytes, type Hex } from "viem"
import { LeanSphincs, signHegota, verifyHegota } from "../../../../packages/lean/hegota/protocol"
import type { HegotaTx } from "../../../../packages/protocol/src/hegota"
self.onmessage = ({ data }: { data: { seed: Hex; tx?: HegotaTx } }) => {
  try {
    const signer = new LeanSphincs(hexToBytes(data.seed))
    const pk = toHex(signer.publicKey)
    const tx = data.tx && signHegota(data.tx, signer)
    if (tx) {
      const proofs = verifyHegota(tx)
      if (proofs.length !== 1 || !proofs[0]) throw Error()
    }
    self.postMessage({ pk, tx })
  } catch {
    self.postMessage({ error: "Local Hegotá proof failed." })
  }
}
