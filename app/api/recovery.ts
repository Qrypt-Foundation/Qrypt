import { get, put } from "@vercel/blob"
import { isAddress, isHex, type Hex } from "viem"
import { recoveryMessage, type RecoveryRecord } from "../src/lib/recovery-format.js"
import { accountSigned, freshTimestamp, json } from "./_account-auth.js"

/**
 * Face ID recovery blobs. Each record is the wallet key material AES-GCM-encrypted under a key only the user's passkey can
 * derive (WebAuthn PRF), so this store only ever holds ciphertext.
 *
 * GET ?id=<sha-256 of the credential id>  -> the record, or 404
 * PUT { id, record, ts, auth }            -> stores it, if `auth` is the account's current leanSPHINCS key signing the EIP-191
 *                                            digest of recoveryMessage(...). `auth` is { pk, signature }; the server checks
 *                                            the key against the account's onchain signer (api/_account-auth.ts).
 */
const path = (id: string) => `recovery/${id}.json`
const validId = (id: unknown): id is Hex => typeof id === "string" && /^0x[0-9a-f]{64}$/.test(id)

async function readRecord(id: Hex): Promise<RecoveryRecord | null> {
  const blob = await get(path(id), { access: "private", useCache: false })
  if (!blob || blob.statusCode !== 200) return null
  return JSON.parse(await new Response(blob.stream).text()) as RecoveryRecord
}

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id")
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  const record = await readRecord(id)
  return record ? json({ record }) : json({ error: "no recovery record for this passkey" }, 404)
}

export async function PUT(request: Request): Promise<Response> {
  let body: { id?: unknown; record?: RecoveryRecord; ts?: unknown; auth?: unknown }
  try {
    body = await request.json()
  } catch {
    return json({ error: "expected a JSON body" }, 400)
  }
  const { id, record, ts, auth } = body
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  if (!record || record.v !== 1 || !isAddress(record.account) || !isHex(record.iv) || !isHex(record.ct)) {
    return json({ error: "malformed record" }, 400)
  }
  if (!freshTimestamp(ts)) return json({ error: "stale or missing timestamp" }, 400)

  const existing = await readRecord(id)
  if (existing && existing.account.toLowerCase() !== record.account.toLowerCase()) {
    return json({ error: "this passkey already recovers a different account" }, 409)
  }

  const authorized = await accountSigned(record.account, recoveryMessage(id, record, ts), auth)
  if (!authorized.ok) return json({ error: authorized.error }, authorized.status)

  await put(path(id), JSON.stringify(record), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" })
  return json({ ok: true })
}
