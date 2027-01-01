import { isAddress, isHex, keccak256, size, type Address, type Hex } from "viem"
import { recoveryMessage, type RecoveryRecord } from "../src/lib/recovery-format.js"
import { accountSigned, freshTimestamp, json, signedBody } from "./_account-auth.js"
import { stands } from "./_chain.js"
import { bursting, BURST_MESSAGE, clientIp, grantOf, listedPerAccount, LOOKUPS_MESSAGE, moved, RECORDS_LIMIT_MESSAGE, recordsPerAccount, recordsPerIp, takeLookup } from "./_limits.js"
import { fromElsewhere } from "./_network.js"
import { keepsRecords, peek, update } from "./_store.js"

export const config = { maxDuration: 30 }

/**
 * Face ID recovery blobs. Each record is a recovery phrase's 32 bytes of entropy AES-GCM-encrypted under a key only the user's
 * passkey can derive (WebAuthn PRF), so this store only ever holds ciphertext. One passkey keeps a record per account, so a
 * replaced recovery phrase and the one before it both come back on a restore. A passkey's records are one document,
 * `recovery/<id>/records.json`, so a lookup is one read and never a listing, and a write that another one beat is decided
 * again (`_store.ts`).
 *
 * GET ?id=<sha-256 of the credential id>  -> { records }, or 404
 * PUT { id, record, ts, auth, member? }   -> adds or replaces the record of `record.account`, if `auth` is that account's
 *                                            current leanSPHINCS key signing authMessage40 of recoveryMessage(id, record, ts).
 *                                            `auth` is { pk, signature }; the server checks the key against the account's
 *                                            onchain signer (api/_account-auth.ts). Nobody can change another account's record.
 *                                            When the id already holds records of other accounts, a new account joins only
 *                                            with `member: { account, auth }`: the same message signed by the current key of
 *                                            an account already recorded under the id. Without it the answer is 403.
 * A key costs nothing to make, so an account that is not deployed may write only if its onboarding is on its way (a wallet
 * saved right after it was created), if it replaces its own record, or if a deployed member co-signs (Replace recovery
 * phrase, which saves the new phrase before it moves anything). A network (IP address) writes at most RECORDS_IP_LIMIT
 * records a UTC day and an account at most 10, shared with push. Lookups need no key, so each instance reads the store for
 * at most 60 a day, 15 for one network, and answers 429 after that (`takeLookup`). Saves go on.
 * A record is exactly { v: 2, account, iv (12 bytes), ct (48 bytes: 32 of entropy and the 16-byte tag), prfSalt (16 to 32 bytes) }.
 */
const path = (id: Hex) => `recovery/${id}/records.json`
const validId = (id: unknown): id is Hex => typeof id === "string" && /^0x[0-9a-f]{64}$/.test(id)
/** Accounts one passkey can recover. */
export const MAX_RECORDS = 16

const sized = (x: unknown, bytes: number): x is Hex => isHex(x) && size(x) === bytes
/** The wallet's PRF salt is 31 bytes; accept any salt from 16 to 32 bytes. */
const saltSized = (x: unknown): x is Hex => isHex(x) && size(x) >= 16 && size(x) <= 32

/** The record as stored, with no other field, or null if it is not one. */
export function cleanRecord(r: unknown): RecoveryRecord | null {
  const x = r as Partial<RecoveryRecord> | null | undefined
  if (!x || x.v !== 2 || typeof x.account !== "string" || !isAddress(x.account) || !sized(x.iv, 12) || !sized(x.ct, 48) || !saltSized(x.prfSalt)) return null
  return { v: 2, account: x.account, iv: x.iv, ct: x.ct, prfSalt: x.prfSalt }
}

export type Admission = { ok: true; joins: boolean } | { ok: false; status: number; error: string }

/**
 * Whether `account` may write under an id that holds records of `recorded`: its own record always (replace), a new one only
 * below MAX_RECORDS and, unless the id is empty, with a member's co-signature (`member`, already checked to be an account
 * recorded there whose key signed).
 */
export function admit(recorded: Address[], account: Address, member: Address | null): Admission {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  if (recorded.some((r) => same(r, account))) return { ok: true, joins: false }
  if (recorded.length >= MAX_RECORDS) return { ok: false, status: 409, error: `this passkey already recovers ${MAX_RECORDS} accounts` }
  if (recorded.length && !(member && recorded.some((r) => same(r, member))))
    return { ok: false, status: 403, error: "this passkey recovers other accounts: a new one joins only with a signature from one of them (member)" }
  return { ok: true, joins: true }
}

interface Records {
  records: RecoveryRecord[]
}

/**
 * What this instance read or saved a moment ago, so that asking again costs the store nothing. Another instance's save shows
 * here at most 30 seconds later, and 5 for an id that had no record.
 */
const known = new Map<Hex, { records: RecoveryRecord[]; until: number }>()
function remembered(id: Hex): RecoveryRecord[] | undefined {
  const k = known.get(id)
  if (k && Date.now() < k.until) return k.records
  known.delete(id)
}
function remember(id: Hex, records: RecoveryRecord[]) {
  if (known.size >= 5_000) known.clear()
  known.set(id, { records, until: Date.now() + (records.length ? 30_000 : 5_000) })
  return records
}

/**
 * The ids that have records, so that strangers guessing ids cannot use up the reads of people who have one. The store's list
 * is read at most every two hours. It may miss a new id, which then counts as a guess. It holds a hash of each id, because
 * whoever asks chooses the id and could make one that begins like another.
 */
const INDEX = "recovery/index.json"
const INDEX_MS = 2 * 60 * 60 * 1000
const named = (id: Hex) => keccak256(id).slice(2, 26)
/** The ids this instance knows to have records, and whether the store's list has them too. */
let index = { ids: new Map<string, boolean>(), next: 0 }
/** Forgets what this instance has read, as a new one would. For tests. */
export function forgetRecords() {
  known.clear()
  index = { ids: new Map(), next: 0 }
}
async function exists(id: Hex): Promise<boolean> {
  if (index.ids.has(named(id))) return true
  if (Date.now() < index.next) return false
  index.next = Date.now() + INDEX_MS
  try {
    const stored = await peek<{ ids: string[] }>(INDEX)
    stored?.ids.forEach((i) => index.ids.set(i, true))
  } catch {
    index.next = Date.now() + 60_000
  }
  return index.ids.has(named(id))
}
/** Best effort: an id the list lacks still works, as a guess, and its next save tries again. */
async function list(id: Hex): Promise<void> {
  const name = named(id)
  if (index.ids.get(name)) return
  const listed = update<{ ids: string[] }, true>(INDEX, (doc) => {
    const ids = doc?.ids ?? []
    return { next: ids.includes(name) ? undefined : { ids: [...ids, name] }, result: true }
  })
  index.ids.set(name, await listed.catch(() => false))
}

export async function GET(request: Request): Promise<Response> {
  if (fromElsewhere(request)) return moved()
  if (bursting(request)) return json({ error: BURST_MESSAGE }, 429)
  if (!keepsRecords()) return json({ error: "passkey recovery is not set up on this site" }, 500)
  const id = new URL(request.url).searchParams.get("id")
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  let records: RecoveryRecord[] | undefined
  try {
    records = remembered(id)
    if (!records) {
      if (!takeLookup((await exists(id)) ? "known" : "guess", clientIp(request), id)) return json({ error: LOOKUPS_MESSAGE }, 429)
      records = remember(id, (await peek<Records>(path(id)))?.records ?? [])
      if (records.length && !index.ids.has(named(id))) index.ids.set(named(id), false)
    }
  } catch {
    return json({ error: "could not reach the store" }, 502)
  }
  return records.length ? json({ records }) : json({ error: "no recovery record for this passkey" }, 404)
}

export async function PUT(request: Request): Promise<Response> {
  if (fromElsewhere(request)) return moved()
  if (bursting(request)) return json({ error: BURST_MESSAGE }, 429)
  if (!keepsRecords()) return json({ error: "passkey recovery is not set up on this site" }, 500)
  const body = await signedBody<{ id: unknown; record: unknown; ts: unknown; auth: unknown; member: { account?: unknown; auth?: unknown } }>(request)
  if (!body) return json({ error: "expected a JSON body" }, 400)
  const { id, ts, auth, member } = body
  if (!validId(id)) return json({ error: "id must be a 32-byte hex hash" }, 400)
  const record = cleanRecord(body.record)
  if (!record) return json({ error: "malformed record: expected { v: 2, account, iv: 12 bytes, ct: 48 bytes, prfSalt: 16 to 32 bytes }" }, 400)
  if (!freshTimestamp(ts)) return json({ error: "stale or missing timestamp" }, 400)
  if (member !== undefined && (typeof member?.account !== "string" || !isAddress(member.account))) return json({ error: "member.account must be an address" }, 400)

  // The client signed the record as it sent it; only the cleaned fields are stored.
  const message = recoveryMessage(id, body.record as RecoveryRecord, ts)
  const authorized = await accountSigned(record.account, message, auth)
  if (!authorized.ok) return json({ error: authorized.error }, authorized.status)

  const save = async (): Promise<Response> => {
    if (recordsPerIp.full(clientIp(request)) || recordsPerAccount.full(record.account.toLowerCase())) return json({ error: RECORDS_LIMIT_MESSAGE }, 429)
    // A key without an account costs nothing, so its reads have a budget.
    // An account that holds test USDC cost a transaction, even before its first payment creates it.
    const standing = await stands(record.account, authorized.deployed)
    if (!standing && !takeLookup("setup", clientIp(request), id)) return json({ error: LOOKUPS_MESSAGE }, 429)
    const recorded = ((await peek<Records>(path(id)))?.records ?? []).map((r) => r.account)
    let cosigner: Address | null = null
    let established = standing
    if (member && recorded.some((r) => r.toLowerCase() === (member.account as string).toLowerCase())) {
      const signed = await accountSigned(member.account as Address, message, member.auth)
      if (!signed.ok) return json({ error: `member: ${signed.error}` }, signed.status)
      cosigner = member.account as Address
      established ||= await stands(cosigner, signed.deployed)
    }
    const admission = admit(recorded, record.account, cosigner)
    if (!admission.ok) return json({ error: admission.error }, admission.status)
    if (!established && admission.joins && !(await grantOf(record.account))) return json({ error: "this account is not set up yet" }, 409)
    if (!recordsPerIp.take(clientIp(request)) || !recordsPerAccount.take(record.account.toLowerCase())) return json({ error: RECORDS_LIMIT_MESSAGE }, 429)

    // Admitted again on what is stored at the write, since another account may have joined meanwhile.
    let stored: RecoveryRecord[] = []
    const saved = await update<Records, Admission>(path(id), (doc) => {
      const records = doc?.records ?? []
      const result = admit(records.map((r) => r.account), record.account, cosigner)
      const others = records.filter((r) => r.account.toLowerCase() !== record.account.toLowerCase())
      const next = result.ok ? { records: [...others, record] } : undefined
      stored = next?.records ?? records
      return { next, result }
    })
    remember(id, stored)
    if (saved.ok && !index.ids.get(named(id)) && listedPerAccount.take(record.account.toLowerCase())) await list(id)
    return saved.ok ? json({ ok: true }) : json({ error: saved.error }, saved.status)
  }
  try {
    return await save()
  } catch {
    return json({ error: "could not reach the store" }, 502)
  }
}
