// An in-memory stand-in for @vercel/blob that counts operations and keeps its rules: a create fails when the path exists, a
// write with `ifMatch` fails when the ETag moved, and `get` without `useCache: false` may serve the previous version.
export class BlobError extends Error {}
export class BlobPreconditionFailedError extends BlobError {}

const blobs = new Map();
let version = 0;
/**
 * For the tests: the stored blobs, operation counts (`put` and `list` are billed as advanced operations, an uncached `get` as
 * a simple one), whether the store is blocked, and a hook that runs once before the next write, as another instance would.
 */
export const stub = (globalThis.__blobStub = { blobs, ops: { put: 0, list: 0, del: 0, get: 0 }, blocked: false, writeMs: 0, beforePut: null });
const use = (op) => {
  stub.ops[op]++;
  if (stub.blocked) throw new BlobError("Vercel Blob: This store has been suspended.");
};

export async function put(path, body, options) {
  use("put");
  const other = stub.beforePut;
  stub.beforePut = null;
  if (other) await other();
  if (stub.writeMs) await new Promise((r) => setTimeout(r, stub.writeMs * (0.75 + Math.random() / 2)));
  const old = blobs.get(path);
  if (options.ifMatch !== undefined && old?.etag !== options.ifMatch) throw new BlobPreconditionFailedError("Vercel Blob: Precondition failed: ETag mismatch.");
  if (old && !options.allowOverwrite) throw new BlobError("Vercel Blob: This blob already exists.");
  blobs.set(path, { body: String(body), previous: old?.body, etag: `"${++version}"`, uploadedAt: new Date(Date.now() + version) });
  return { pathname: path, etag: `"${version}"` };
}
export async function get(path, options) {
  use("get");
  const blob = blobs.get(path);
  if (!blob) return null;
  const body = options.useCache === false ? blob.body : (blob.previous ?? blob.body);
  return { statusCode: 200, stream: new Response(body).body, blob: { etag: blob.etag } };
}
export async function del(paths) {
  for (const path of [paths].flat()) {
    use("del");
    blobs.delete(path);
  }
}
export async function list({ prefix = "", limit = 1000 } = {}) {
  use("list");
  const found = [...blobs].filter(([path]) => path.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
  return { blobs: found.slice(0, limit).map(([pathname, b]) => ({ pathname, uploadedAt: b.uploadedAt })), hasMore: found.length > limit };
}
