import { hashMessage, isHex, size, type Address, type Hex } from "viem"
import { PK_LEN, SIG_LEN } from "../../packages/lean/hegota/protocol.js"
import { authorizeAccount, needsSigner } from "../../packages/protocol/src/hegota-account/server.js"
import { SELECTOR } from "../../packages/protocol/src/hegota-account/v2.js"
import { client } from "./_chain.js"

/**
 * Shared by the API routes that let an account write to our store: no passwords, the account's own leanSPHINCS key signs
 * the EIP-191 digest of the request's message, and the server checks that key against what the account holds onchain.
 */

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } })

const MAX_SKEW_MS = 5 * 60 * 1000

export const freshTimestamp = (ts: unknown): ts is number => typeof ts === "number" && Math.abs(Date.now() - ts) <= MAX_SKEW_MS

/** What a request carries to prove the account's key signed it: `signDigest(signer, hashMessage(message))`. */
export interface AccountAuth {
  /** 36-byte leanSPHINCS public key. */
  pk: Hex
  /** 5,646-byte signature. */
  signature: Hex
}

const wellFormed = (auth: unknown): auth is AccountAuth => {
  const a = auth as Partial<AccountAuth> | null | undefined
  return !!a && isHex(a.pk) && size(a.pk) === PK_LEN && isHex(a.signature) && size(a.signature) === SIG_LEN
}

export type AuthResult = { ok: true } | { ok: false; status: number; error: string }

/** Reads the account's code (and signer, for a v2 account) and decides. Reads fail closed with a 502. */
export async function accountSigned(account: Address, message: string, auth: unknown): Promise<AuthResult> {
  if (!wellFormed(auth)) return { ok: false, status: 400, error: "auth must be { pk: 36-byte hex, signature: 5,646-byte hex }" }
  let code: Hex
  let signerWord: Hex | null = null
  try {
    code = ((await client.getCode({ address: account })) ?? "0x") as Hex
    if (needsSigner(code)) {
      signerWord = (await client.call({ to: account, data: SELECTOR.signer })).data ?? null
    }
  } catch {
    return { ok: false, status: 502, error: "could not read the account from the chain" }
  }
  const decision = authorizeAccount({ account, code, signerWord, pk: auth.pk, digest: hashMessage(message), signature: auth.signature })
  return decision.ok ? { ok: true } : { ok: false, status: 401, error: decision.reason }
}
