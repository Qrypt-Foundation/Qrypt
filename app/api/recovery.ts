import { get, put } from "@vercel/blob"
import { isAddress, isHex, type Hex } from "viem"
import { recoveryMessage, type RecoveryRecord } from "../src/lib/recovery-format.js"
import { accountSigned, freshTimestamp, json } from "./_account-auth.js"

/**
 * Face ID recovery blobs. Each record is a recovery phrase's 32 bytes of entropy AES-GCM-encrypted under a key only the user's
 * passkey can derive (WebAuthn PRF), so this store only ever holds ciphertext. One passkey keeps a record per account, so a
 * replaced recovery phrase and the one before it both come back on a restore.
 *
 * GET ?id=<sha-256 of the credential id>  -> { records }, or 404
 * PUT { id, record, ts, auth }            -> adds or replaces the record of `record.account`, if `auth` is that account's current
 *                                            leanSPHINCS key signing the EIP-191 digest of recoveryMessage(...). `auth` is
 *                                            { pk, signature }; the server checks the key against the account's onchain signer
 *                                            (api/_account-auth.ts). Nobody can change another account's record.
 */
const path = (id: string) => `recovery/${id}.json`
const validId = (id: unknown): id is Hex => typeof id === "string" && /^0x[0-9a-f]{64}$/.test(id)
/** Accounts one passkey can recover. Each needs its own account's key to be added. */
const MAX_RECORDS = 16

/** Earlier blobs held one record of version 1, a seed no Hegotá wallet reads. They count as empty. */
async function readRecords(id: Hex): Promise<RecoveryRecord[]> {
  const blob = await get(path(id), { access: "private", useCache: false })
  if (!blob || blob.statusCode !== 200) return []
  const stored = JSON.parse(await new Response(blob.stream).text()) as { records?: RecoveryRecord[] }
  return Array.isArray(stored.records) ? stored.records.filter((r) => r?.v === 2) : []
}

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id")
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  const records = await readRecords(id)
  return records.length ? json({ records }) : json({ error: "no recovery record for this passkey" }, 404)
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
  if (!record || record.v !== 2 || !isAddress(record.account) || !isHex(record.iv) || !isHex(record.ct) || !isHex(record.prfSalt)) {
    return json({ error: "malformed record" }, 400)
  }
  if (!freshTimestamp(ts)) return json({ error: "stale or missing timestamp" }, 400)

  const authorized = await accountSigned(record.account, recoveryMessage(id, record, ts), auth)
  if (!authorized.ok) return json({ error: authorized.error }, authorized.status)

  const others = (await readRecords(id)).filter((r) => r.account.toLowerCase() !== record.account.toLowerCase())
  if (others.length >= MAX_RECORDS) return json({ error: "this passkey already recovers " + MAX_RECORDS + " accounts" }, 409)
  await put(path(id), JSON.stringify({ records: [...others, record] }), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  })
  return json({ ok: true })
}
