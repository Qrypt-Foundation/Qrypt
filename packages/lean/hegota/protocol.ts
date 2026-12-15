/**
 * The Hegotá LEANSPHINCS_VERIFIER of ethereum/execution-specs 58942c65b3
 * (src/ethereum/forks/bogota/vm/protocol_verifiers/leansphincs.py), and a signer for Qrypt's canonical digest,
 * the frame transaction's signing hash. Offline only: no RPC, no key storage, no submission.
 */
import { bytesToHex, hexToBytes, keccak256, size, type Address, type Hex } from "viem";
import { hegotaHashes, leanProofFrame, type HegotaTx } from "../../protocol/src/hegota.js";
import { hegotaFixture } from "../../protocol/src/profiles.js";
import { LeanSphincs, MSG_LEN, PK_LEN, SIG_LEN, verify } from "./scheme.js";

/** Provisional devnet address of the verifier (protocol_verifiers/__init__.py). */
export const LEANSPHINCS_VERIFIER: Address = "0x00000000000000000000000000000000000081a3";
/** The proof `pk || signature`. */
export const PROOF_LEN = PK_LEN + SIG_LEN;
const ZERO_MESSAGE = bytesToHex(new Uint8Array(32));

/** The scheme signs 36 bytes; the verifier signs the 32-byte claim message followed by four zero bytes. */
export function paddedMessage(message: Hex): Uint8Array {
  const padded = hexToBytes(hegotaFixture.message(message));
  if (padded.length !== MSG_LEN) throw RangeError("message");
  return padded;
}

/** leansphincs_verifier: `data` is `key (32) || msg (32) || pk (36) || signature (5646)`. */
export function leansphincsVerifier(data: Hex): boolean {
  if (data.length !== 2 + 2 * (64 + PROOF_LEN) || !/^0x[0-9a-fA-F]+$/.test(data)) return false;
  const bytes = hexToBytes(data);
  const publicKey = bytes.subarray(64, 64 + PK_LEN);
  if (bytesToHex(bytes.subarray(0, 32)) !== keccak256(publicKey)) return false;
  return verify(publicKey, paddedMessage(bytesToHex(bytes.subarray(32, 64))), bytes.subarray(64 + PK_LEN));
}

/** Sign a 32-byte digest as the Hegotá verifier checks it. */
export const signDigest = (signer: LeanSphincs, digest: Hex): Hex => bytesToHex(signer.sign(paddedMessage(digest)));

/** A proof frame with a zero claim message (the signing hash) and a zero signature of the final length. */
export const placeholderFrame = (signer: LeanSphincs) =>
  leanProofFrame(bytesToHex(signer.publicKey), null, bytesToHex(new Uint8Array(SIG_LEN)));

/**
 * Fill every leanSPHINCS proof frame of `signer`'s key that claims the canonical digest. The signing hash commits
 * to each proof's length, not its bytes, so it is the same before and after.
 */
export function signHegota(tx: HegotaTx, signer: LeanSphincs): HegotaTx {
  const { sigHash } = hegotaHashes(tx);
  const key = keccak256(signer.publicKey);
  const candidates = tx.frames.filter((frame) =>
    frame.mode === 3 && frame.target?.toLowerCase() === LEANSPHINCS_VERIFIER &&
    frame.data.slice(0, 66).toLowerCase() === key && frame.data.slice(66, 130) === ZERO_MESSAGE.slice(2)
  );
  if (!candidates.length) throw Error("No canonical leanSPHINCS proof frame for this key");
  if (candidates.some((frame) => size(frame.data) !== 64 + PROOF_LEN)) throw Error("Invalid proof length");
  const signature = signDigest(signer, sigHash);
  const { data } = leanProofFrame(bytesToHex(signer.publicKey), null, signature);
  // The caller's verifier gas budget is part of the signed envelope.
  const frames = tx.frames.map((frame) => candidates.includes(frame) ? { ...frame, data } : frame);
  const signed = { ...tx, frames };
  if (hegotaHashes(signed).sigHash !== sigHash) throw Error("Signing hash changed");
  return signed;
}

/** Evaluate each proof claim of the transaction, a zero claim message resolved to the signing hash. */
export function verifyHegota(tx: HegotaTx): boolean[] {
  const { claims } = hegotaHashes(tx);
  const targets = tx.frames.filter((f) => f.mode === 3).map((f) => f.target);
  return claims.map((c, i) =>
    targets[i]?.toLowerCase() === LEANSPHINCS_VERIFIER ? leansphincsVerifier(`${c.key}${c.message.slice(2)}${c.proof.slice(2)}`) : false,
  );
}

export { LeanSphincs, verify, PROFILES, SIG_LAYOUT, MSG_LEN, PK_LEN, SIG_LEN, SEED_LEN } from "./scheme.js";
