import { bytesToHex } from "viem";
import { LEANSPHINCS_VERIFIER, LeanSphincs, leansphincsVerifier, signDigest } from "../../lean/hegota/protocol.js";
import { fillLeanProof, hegotaHashes, sigHash40, type HegotaTx } from "./hegota.js";

/** Signs the 40-byte signature hash and fills the signer's PROOF frame. The hash elides proofs, so the placeholder's bytes don't matter. */
export function signHegota(tx: HegotaTx, signer: LeanSphincs): HegotaTx {
  const pk = bytesToHex(signer.publicKey);
  return fillLeanProof(tx, pk, signDigest(signer, sigHash40(tx)));
}

/** For each PROOF frame, whether it is a leanSPHINCS claim the 0x81a3 verifier accepts. */
export const verifyHegota = (tx: HegotaTx): boolean[] =>
  hegotaHashes(tx).claims.map((c) => c.verifier === LEANSPHINCS_VERIFIER && leansphincsVerifier(c.verifierInput));
