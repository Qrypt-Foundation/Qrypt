import { isHex, size, type Address, type Hex } from "viem"
import { PK_LEN, SIG_LEN } from "../../packages/lean/hegota/protocol.js"
import { authMessage40, authorizeAccount, needsSigner } from "../../packages/protocol/src/hegota-account/server.js"
import { SIGNER_CALLDATA } from "../../packages/protocol/src/hegota-account/v3.js"
import { client } from "./_chain.js"

/**
 * Shared by the API routes that let an account write to our store: no passwords, the account's own leanSPHINCS key signs
 * `authMessage40(message)` (SHAKE256-40 of the EIP-191 preimage of the request's message), and the server checks that key
 * against the one `signer()` reports onchain.
 */

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } })

/** Two leanSPHINCS signatures in hex and the record around them. */
const MAX_BODY_CHARS = 40_000
/** The request's JSON object, or null when it is not one or too large to be a record. */
export async function signedBody<T>(request: Request): Promise<Partial<T> | null> {
  try {
    const text = await request.text()
    const body: unknown = text.length > MAX_BODY_CHARS ? null : JSON.parse(text)
    return typeof body === "object" ? body : null
  } catch {
    return null
  }
}

const MAX_SKEW_MS = 5 * 60 * 1000

export const freshTimestamp = (ts: unknown): ts is number => typeof ts === "number" && Math.abs(Date.now() - ts) <= MAX_SKEW_MS

/** What a request carries to prove the account's key signed it: `signDigest(signer, authMessage40(message))`. */
export interface AccountAuth {
  /** 40-byte leanSPHINCS public key, the account's current one. */
  pk: Hex
  /** 6,772-byte signature. */
  signature: Hex
}

const wellFormed = (auth: unknown): auth is AccountAuth => {
  const a = auth as Partial<AccountAuth> | null | undefined
  return !!a && isHex(a.pk) && size(a.pk) === PK_LEN && isHex(a.signature) && size(a.signature) === SIG_LEN
}

/** `deployed` is false for an account that has no code yet: its first key signed, which costs nobody anything. */
export type AuthResult = { ok: true; deployed: boolean } | { ok: false; status: number; error: string }

/** Reads the account's code (and `signer()`, for a v3 account) and decides. Reads fail closed with a 502. */
export async function accountSigned(account: Address, message: string, auth: unknown): Promise<AuthResult> {
  if (!wellFormed(auth)) return { ok: false, status: 400, error: `auth must be { pk: ${PK_LEN}-byte hex, signature: ${SIG_LEN}-byte hex }` }
  let code: Hex
  let signer: Hex | null = null
  try {
    code = ((await client.getCode({ address: account })) ?? "0x") as Hex
    if (needsSigner(code)) signer = (await client.call({ to: account, data: SIGNER_CALLDATA })).data ?? null
  } catch {
    return { ok: false, status: 502, error: "could not read the account from the chain" }
  }
  const decision = authorizeAccount({ account, code, signer, pk: auth.pk, message: authMessage40(message), signature: auth.signature })
  return decision.ok ? { ok: true, deployed: decision.kind === "v3" } : { ok: false, status: 401, error: decision.reason }
}
