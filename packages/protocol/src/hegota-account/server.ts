// Off-chain signature check for Qrypt's own APIs against a v2 account's current key. No RPC: the caller reads the chain.
import { concat, isAddress, isHex, keccak256, size, slice, type Address, type Hex } from "viem";
import { LEANSPHINCS_VERIFIER, leansphincsVerifier, PK_LEN, SIG_LEN } from "../../../lean/hegota/protocol.js";
import { verifyHegota } from "../hegota-sign.js";
import type { HegotaTx } from "../hegota.js";
import { identity } from "./index.js";
import { identityV2, RUNTIME_V2 } from "./v2.js";

export interface ServerSignature {
  account: Address;
  /** 36-byte leanSPHINCS public key that signed. */
  pk: Hex;
  /** 32-byte digest that was signed (`signDigest(signer, digest)`). */
  digest: Hex;
  /** 5,646-byte leanSPHINCS signature. */
  signature: Hex;
  /**
   * `signer()[1]` read from the deployed account, or null when the account has no code yet. The caller should also see
   * `signer()[0]` is the leanSPHINCS verifier `0x…81a3`.
   */
  keyHashOnChain: Hex | null;
}

/**
 * True when `pk` is the account's current key and `signature` is its leanSPHINCS signature of `digest`. An undeployed
 * account's key is the one its address commits to. Malformed input returns false.
 */
export function serverVerifySignature(p: ServerSignature): boolean {
  if (!isAddress(p.account, { strict: false }) || !isHex(p.pk) || size(p.pk) !== PK_LEN) return false;
  if (!isHex(p.digest) || size(p.digest) !== 32 || !isHex(p.signature) || size(p.signature) !== SIG_LEN) return false;
  const keyHash = keccak256(p.pk);
  if (p.keyHashOnChain === null) {
    if (identityV2(p.pk).address !== p.account.toLowerCase()) return false;
  } else if (!isHex(p.keyHashOnChain) || p.keyHashOnChain.toLowerCase() !== keyHash) return false;
  return leansphincsVerifier(concat([keyHash, p.digest, p.pk, p.signature]));
}

/** What `eth_getCode(account)` and `eth_call signer()` returned. `signerWord` is the raw 64-byte return, or null if not read. */
export interface AccountState {
  account: Address;
  code: Hex;
  signerWord: Hex | null;
}

export type Authorization =
  | { ok: true; kind: "v2" | "v2-undeployed" | "v1" | "v1-undeployed" }
  | { ok: false; reason: string };

const refuse = (reason: string): Authorization => ({ ok: false, reason });

/** True when the runtime is the one account kind that can hold a key: v2 reads its signer from storage. */
export const needsSigner = (code: Hex) => code.toLowerCase() === RUNTIME_V2.toLowerCase();

/**
 * Whether the leanSPHINCS key `pk` currently controls `account`, given what the chain says about it. No signature is
 * checked here. Accounts the key does not control, such as one rotated to secp256k1, come back with a reason.
 */
export function accountHoldsKey({ account, code, signerWord }: AccountState, pk: Hex): Authorization {
  if (!isHex(pk) || size(pk) !== PK_LEN) return refuse("pk must be a 36-byte leanSPHINCS public key");
  if (!isAddress(account, { strict: false })) return refuse("malformed account");
  const me = account.toLowerCase();
  const lowerCode = code.toLowerCase();
  if (lowerCode === RUNTIME_V2.toLowerCase()) {
    if (!isHex(signerWord ?? "0x") || signerWord === null || size(signerWord) !== 64) return refuse("could not read the account's signer");
    const verifier = `0x${signerWord.slice(26, 66)}`;
    const keyHash = `0x${signerWord.slice(66)}`;
    if (verifier.toLowerCase() !== LEANSPHINCS_VERIFIER) return refuse("this account has rotated to a key that is not leanSPHINCS, so this request cannot be authorized");
    if (keyHash.toLowerCase() !== keccak256(pk)) return refuse("pk is not this account's current key");
    return { ok: true, kind: "v2" };
  }
  if (lowerCode === "0x") {
    if (identityV2(pk).address === me) return { ok: true, kind: "v2-undeployed" };
    if (identity(pk).address.toLowerCase() === me) return { ok: true, kind: "v1-undeployed" };
    return refuse("pk does not belong to this account");
  }
  const v1 = identity(pk);
  if (lowerCode === v1.runtime.toLowerCase() && v1.address.toLowerCase() === me) return { ok: true, kind: "v1" };
  return refuse("this account runs code that Qrypt cannot authorize");
}

export interface AccountAuth extends AccountState {
  pk: Hex;
  /** 32-byte EIP-191 digest of the signed message. */
  digest: Hex;
  signature: Hex;
}

/**
 * The decision behind Qrypt's own APIs (recovery, push): does `signature` prove that `pk` signed `digest` and that `pk`
 * currently controls `account`? Pure: the caller reads `code` and `signerWord` from the chain.
 */
export function authorizeAccount(p: AccountAuth): Authorization {
  const held = accountHoldsKey(p, p.pk);
  if (!held.ok) return held;
  const ok =
    held.kind === "v2" || held.kind === "v2-undeployed"
      ? serverVerifySignature({
          account: p.account,
          pk: p.pk,
          digest: p.digest,
          signature: p.signature,
          keyHashOnChain: held.kind === "v2" ? (`0x${p.signerWord!.slice(66)}` as Hex) : null,
        })
      : isHex(p.digest) && size(p.digest) === 32 && isHex(p.signature) && size(p.signature) === SIG_LEN &&
        leansphincsVerifier(concat([keccak256(p.pk), p.digest, p.pk, p.signature]));
  return ok ? held : refuse("the account's key did not sign this");
}

/**
 * For the gas sponsor: the transaction must carry a canonical leanSPHINCS proof (zero claim message, so it signs the
 * transaction's own signing hash) that verifies and whose key currently controls the sender. Anything else would fail
 * the account's VERIFY frame, and the sponsor should not spend effort co-signing it. Other proofs, such as the sponsor's
 * own secp256k1 one or a rotation's new key, are ignored here.
 */
export function authorizeSponsoredProofs(tx: HegotaTx, state: Omit<AccountState, "account">): Authorization {
  const account = tx.sender;
  const proofFrames = tx.frames.filter((f) => f.mode === 3);
  const valid = verifyHegota(tx);
  let why = "no valid leanSPHINCS signature of the account's key on this transaction";
  for (let i = 0; i < proofFrames.length; i++) {
    const f = proofFrames[i];
    if (!valid[i] || f.target?.toLowerCase() !== LEANSPHINCS_VERIFIER || BigInt(slice(f.data, 32, 64)) !== 0n) continue;
    const held = accountHoldsKey({ account, ...state }, slice(f.data, 64, 100));
    if (held.ok) return held;
    why = held.reason;
  }
  return refuse(why);
}
