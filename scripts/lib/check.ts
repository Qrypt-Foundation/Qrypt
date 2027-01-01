// Prints one line per check and counts the failures, for scripts that run many checks and report at the end.
export function checks() {
  let failed = 0;
  return {
    check(ok: boolean, what: string) {
      console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
      if (!ok) failed++;
    },
    failed: () => failed,
  };
}
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Handler = (r: Request) => Promise<Response> | Response;
/** Calls an API route's handler in this process. */
export async function call(handler: Handler, method: string, body?: unknown, o: { url?: string; ip?: string; network?: string } = {}) {
  const headers = { "content-type": "application/json", ...(o.ip && { "x-forwarded-for": o.ip }), ...(o.network && { "x-qrypt-network": o.network }) };
  const res = await handler(new Request(o.url ?? "http://localhost/api", { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as Json };
}
