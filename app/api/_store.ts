import { BlobPreconditionFailedError, get, put } from "@vercel/blob"

/**
 * Small JSON documents that several function instances change at once, in the project's private Vercel Blob store. A change
 * reads the document past the CDN cache (`useCache: false`, which Vercel guarantees returns the latest content), and writes
 * it only if nobody else has since (`ifMatch` on the ETag), so nothing is lost or counted twice.
 *
 * Blob is a scarce resource: the Hobby plan includes 2,000 writes, copies and listings and 10,000 uncached reads a month, and
 * past either the whole store is blocked for 30 days. So nothing here lists, a change is one read and one write, and no
 * payment depends on the store (`_budget.ts`).
 *
 * Without Blob credentials the documents live in this process's memory, which is right for local runs and previews. In
 * production that would reset every limit with each new instance, so there it throws `StoreMissing`.
 */
const memory = new Map<string, string>()
export const persistent = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID)
/**
 * Whether a record written here is still there later. On Vercel only the store can promise that, previews included. A local
 * dev server keeps its own memory for as long as it runs, so tests need no store and never write to the real one.
 */
export const keepsRecords = () => persistent() || !(process.env.VERCEL || process.env.VERCEL_ENV)

export class StoreMissing extends Error {
  constructor() {
    super("the Vercel Blob store is not configured: connect it to this project (BLOB_READ_WRITE_TOKEN or BLOB_STORE_ID)")
  }
}

// The SDK retries ten times with growing pauses by default, longer than a function may run.
process.env.VERCEL_BLOB_RETRIES ??= "2"
const TIMEOUT_MS = 5_000

const queues = new Map<string, Promise<unknown>>()
/** Runs the jobs of one name one after another in this instance. */
export function serially<T>(name: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(name) ?? Promise.resolve()).then(job, job)
  queues.set(name, run.catch(() => undefined))
  return run
}

interface Read {
  body: string | null
  etag: string | null
}

async function read(path: string): Promise<Read> {
  if (!persistent()) {
    if (process.env.VERCEL_ENV === "production") throw new StoreMissing()
    return { body: memory.get(path) ?? null, etag: null }
  }
  const blob = await get(path, { access: "private", useCache: false, abortSignal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!blob || blob.statusCode !== 200) return { body: null, etag: null }
  // A proxy that compresses the body marks the same ETag weak.
  return { body: await new Response(blob.stream).text(), etag: blob.blob.etag.replace(/^W\//, "") }
}

/** False when another writer got there first. */
async function write(path: string, body: string, seen: Read): Promise<boolean> {
  if (!persistent()) {
    if ((memory.get(path) ?? null) !== seen.body) return false
    memory.set(path, body)
    return true
  }
  const options = { access: "private", addRandomSuffix: false, contentType: "application/json", abortSignal: AbortSignal.timeout(TIMEOUT_MS) } as const
  try {
    await put(path, body, seen.etag === null ? { ...options, allowOverwrite: false } : { ...options, allowOverwrite: true, ifMatch: seen.etag })
    return true
  } catch (err) {
    if (err instanceof BlobPreconditionFailedError) return false
    // Creating a document that exists fails with a plain BlobError, so look instead of matching its text.
    if (seen.etag === null && (await read(path)).body !== null) return false
    throw err
  }
}

const ATTEMPTS = 12
const GIVE_UP_MS = 20_000

/**
 * Changes the document at `path` (null when there is none yet). `change` returns the next document, or none to leave it, and
 * a result for the caller. It runs again on a fresh copy whenever another writer wins.
 */
export function update<T, R>(path: string, change: (doc: T | null) => { next?: T; result: R }): Promise<R> {
  return serially(path, async () => {
    const began = Date.now()
    for (let attempt = 1; attempt <= ATTEMPTS && Date.now() - began < GIVE_UP_MS; attempt++) {
      const seen = await read(path)
      const { next, result } = change(seen.body === null ? null : (JSON.parse(seen.body) as T))
      if (next === undefined || (await write(path, JSON.stringify(next), seen))) return result
      // Spread out by how long a round takes here, so that the writers stop meeting.
      const round = (Date.now() - began) / attempt
      await new Promise((r) => setTimeout(r, Math.random() * (round + 10) * Math.min(attempt, 6)))
    }
    throw Error("the store is busy")
  })
}

/** Reads the document at `path`. */
export async function peek<T>(path: string): Promise<T | null> {
  const { body } = await read(path)
  return body === null ? null : (JSON.parse(body) as T)
}
