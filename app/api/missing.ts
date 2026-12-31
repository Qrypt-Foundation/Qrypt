/**
 * Answers for a file that is not in /assets (the rewrite in vercel.json). The one-year cache rule there also covers paths without a
 * file, and only a function's own Cache-Control overrides it. A browser that kept such a 404 could not open the page after a
 * rollback brought the file back.
 */
export function GET() {
  return new Response("Not found\n", { status: 404, headers: { "cache-control": "no-store" } })
}
