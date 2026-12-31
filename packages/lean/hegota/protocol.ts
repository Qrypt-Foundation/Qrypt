/**
 * EIP-8141's LEANSPHINCS_VERIFIER (0x81a3) as the EIP defines it at 19ca3abf, and the signer's
 * seam for callers: `signDigest` signs a 40-byte message, the signing hash or an explicit claim message, as given.
 * Building the claim, resolving a zero message to the signing hash and filling proof frames belong to
 * packages/protocol. Offline only: no RPC, no key storage, no submission.
 */
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { MSG_LEN, PK_LEN, SIG_LEN, verify } from "./scheme.js";
import { LeanSphincs } from "./signer.js";

/** Provisional devnet address of the verifier. */
export const LEANSPHINCS_VERIFIER: Address = "0x00000000000000000000000000000000000081a3";
/** The verifier's input: the resolved claim `k (40) || m (40) || pk || msg`, then the signature. 6,854 bytes. */
export const VERIFIER_INPUT_LEN = 2 + PK_LEN + MSG_LEN + SIG_LEN;

/** leansphincs_verifier: false for any input that is not the right length, lengths or hex. */
export function leansphincsVerifier(input: Hex): boolean {
  if (input.length !== 2 + 2 * VERIFIER_INPUT_LEN || !/^0x[0-9a-fA-F]*$/.test(input)) return false;
  const bytes = hexToBytes(input);
  if (bytes[0] !== PK_LEN || bytes[1] !== MSG_LEN) return false;
  const msgAt = 2 + PK_LEN;
  return verify(bytes.subarray(2, msgAt), bytes.subarray(msgAt, msgAt + MSG_LEN), bytes.subarray(msgAt + MSG_LEN));
}

/** Sign a 40-byte message as the verifier checks it: unpadded, unhashed. */
export const signDigest = (signer: LeanSphincs, message: Hex): Hex => bytesToHex(signer.sign(hexToBytes(message)));

export {
  AUTOMATED_SIGNING_LIMIT,
  MSG_LEN,
  PK_LEN,
  PROFILES,
  SEED_LEN,
  SIG_LAYOUT,
  SIG_LEN,
  STANDARD_SIGNING_LIMIT,
  publicKeyPrefix,
  verify,
  type Profile,
} from "./scheme.js";
export { LeanSphincs };
