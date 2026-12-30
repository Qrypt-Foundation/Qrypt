// Off-chain signature check for Qrypt's own APIs (recovery, push) against a v3 account's current key. No RPC: the caller
// reads the chain. Browser-safe, so the wallet signs with the same `authMessage40`.
import { bytesToHex, concat, hexToBytes, isAddress, isHex, size, toPrefixedMessage, type Address, type Hex } from "viem";
import { LEANSPHINCS_VERIFIER, leansphincsVerifier, PK_LEN, SIG_LEN } from "../../../lean/hegota/protocol.js";
import { shake256 } from "../../../lean/hegota/shake.js";
import { CLAIM_LENGTHS, RUNTIME_V3, decodeSigner, identityV3 } from "./v3.js";

/**
 * The 40-byte message an account key signs to authorize a write: SHAKE256 with 40 bytes of output over the EIP-191
 * preimage `"\x19Ethereum Signed Message:\n" ‖ len(message) ‖ message`. The preimage starts with 0x19 and a frame
 * transaction's signing preimage with 0x06, so no auth signature is also a transaction signature.
 */
export const authMessage40 = (message: string): Hex => bytesToHex(shake256(hexToBytes(toPrefixedMessage(message)), 40));

/** What `eth_getCode(account)` and `eth_call signer()` returned. `signer` is the raw return, or null if not read. */
export interface AccountState {
  account: Address;
  code: Hex;
  signer: Hex | null;
}

export type Authorization = { ok: true; kind: "v3" | "v3-undeployed" } | { ok: false; reason: string };

const refuse = (reason: string): Authorization => ({ ok: false, reason });

/** True when the code is the v3 runtime, so the caller must also read `signer()`. */
export const needsSigner = (code: Hex) => code.toLowerCase() === RUNTIME_V3.toLowerCase();

/**
 * Whether the leanSPHINCS key `pk` currently controls `account`. A deployed account must run v3 and report `(0x…81a3,
 * pk)` from `signer()`. An account with no code yet must sit at `pk`'s own v3 address, which only its first key has.
 */
export function accountHoldsKey({ account, code, signer }: AccountState, pk: Hex): Authorization {
  if (!isHex(pk) || size(pk) !== PK_LEN) return refuse(`pk must be a ${PK_LEN}-byte leanSPHINCS public key`);
  if (!isAddress(account, { strict: false })) return refuse("malformed account");
  if (needsSigner(code)) {
    let current;
    try {
      current = decodeSigner(signer ?? "0x");
    } catch {
      return refuse("could not read the account's signer");
    }
    if (current.verifier !== LEANSPHINCS_VERIFIER) return refuse("this account's key is not leanSPHINCS, so this request cannot be authorized");
    if (current.key !== pk.toLowerCase()) return refuse("pk is not this account's current key");
    return { ok: true, kind: "v3" };
  }
  if (code === "0x") return identityV3(pk).address === account.toLowerCase() ? { ok: true, kind: "v3-undeployed" } : refuse("pk does not belong to this account");
  return refuse("this account runs code that Qrypt cannot authorize");
}

export interface AccountAuth extends AccountState {
  pk: Hex;
  /** `authMessage40(request message)`. */
  message: Hex;
  /** 6,772-byte leanSPHINCS signature of `message`. */
  signature: Hex;
}

/** Does `signature` prove that `pk` signed `message`, and does `pk` currently control `account`? */
export function authorizeAccount(p: AccountAuth): Authorization {
  const held = accountHoldsKey(p, p.pk);
  if (!held.ok) return held;
  if (!isHex(p.message) || size(p.message) !== 40 || !isHex(p.signature) || size(p.signature) !== SIG_LEN) return refuse("malformed signature");
  return leansphincsVerifier(concat([CLAIM_LENGTHS, p.pk, p.message, p.signature])) ? held : refuse("the account's key did not sign this");
}
