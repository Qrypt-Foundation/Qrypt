// How the built site starts: what vercel.json lets a browser keep, a route whose code does not arrive, and the prerendered
// landing page. No network, no keys. Needs `pnpm --filter app build` first.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Route } from "playwright";
import { GET as missing } from "../app/api/missing.ts";
import { DIST, origin } from "./lib/offline-chain.ts";

const APP = resolve(import.meta.dirname, "../app");
assert(existsSync(join(DIST, "app.html")), "build the app first: pnpm --filter app build");
const ok = (text: string) => console.log("PASS " + text);

// ---- What a browser may keep for a year ----
type Rule = { source: string; destination: string; headers: { key: string; value: string }[] };
const vercel: { headers: Rule[]; rewrites: Rule[] } = JSON.parse(readFileSync(join(APP, "vercel.json"), "utf8"));
/** Enough of Vercel's source syntax for the rules here: a path, or a path with a group. */
const matches = (rule: Rule, path: string) => new RegExp(`^${rule.source}$`).test(path);
const cacheRules = vercel.headers.filter((rule) => rule.headers.some((h) => h.key.toLowerCase() === "cache-control"));
// The rule covers only names that no page asks for, until a deploy has shown that Vercel sends a missing one with no-store.
const trial = cacheRules.every((rule) => rule.source === "/assets/cache-check-(.*)");
const files = readdirSync(DIST, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(DIST.length));
// Vite copies public/ as it is. A file from there under /assets would keep its name when it changes.
assert(!existsSync(join(APP, "public/assets")), "app/public/assets would be cached for a year under names without a hash");
for (const file of files) {
  const kept = cacheRules.some((rule) => matches(rule, file));
  const hashed = /^\/assets\/[^/]+-[\w-]{8}\.\w+$/.test(file);
  assert.equal(kept, hashed && !trial, `${file} ${kept ? "is cached for a year, but its name has no hash" : "has a hash, but is not cached"}`);
}
ok(trial ? "the cache rule is on trial, and covers no file yet" : `the ${files.filter((f) => f.startsWith("/assets/")).length} hashed files are cached for a year, and nothing else is`);

const gone = "/assets/app-AAAAAAAA.js";
assert.equal(vercel.rewrites.find((rule) => matches(rule, gone))?.destination, "/api/missing");
assert.deepEqual([missing().status, missing().headers.get("cache-control")], [404, "no-store"]);
ok("a file that is not there is a 404 that no browser keeps");

// ---- In a browser ----
const browser = await chromium.launch({ channel: "chromium" });
/** The built site. `intercept` may answer a request itself. */
async function open(intercept: (route: Route, path: string) => Promise<void> | undefined = () => undefined) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await context.route("**/*", (route) => {
    const { pathname } = new URL(route.request().url());
    const html = pathname === "/" ? "/index.html" : vercel.rewrites.find((rule) => rule.source === pathname)?.destination;
    return intercept(route, pathname) ?? route.fulfill({ path: DIST + (html ?? pathname) });
  });
  return { context, page, errors };
}
const failures: [string, (route: Route) => Promise<void>][] = [
  ["is gone after a deploy", (route) => route.fulfill({ status: 404, body: "Not found" })],
  ["is cut off", (route) => route.abort("connectionreset")],
];
try {
  for (const [what, fail] of failures)
    for (const [path, chunk] of [["/app", /^\/assets\/app-/], ["/connect", /^\/assets\/connect-web-/]] as const) {
      let broken = true;
      const { context, page, errors } = await open((route, asked) => (broken && chunk.test(asked) ? fail(route) : undefined));
      await page.goto(origin + path);
      await page.getByRole("heading", { name: "This page did not load" }).waitFor();
      assert(errors.some((e) => /dynamically imported module/.test(e)), "the error is still reported");
      broken = false;
      await page.getByRole("button", { name: "Reload" }).click();
      await page.getByRole("heading", { name: "This page did not load" }).waitFor({ state: "detached" });
      await page.locator("#root button, #root [data-slot]").first().waitFor();
      await context.close();
      ok(`${path} says so when its code ${what}, and Reload opens it`);
    }

  const wallet = await open();
  await wallet.page.goto(origin + "/app");
  await wallet.page.getByRole("button", { name: "Create a new wallet" }).first().waitFor();
  const worker = await wallet.page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL);
  assert.equal(worker, origin + "/sw.js");
  assert.deepEqual(wallet.errors, []);
  ok("/app registers the notification service worker");
  await wallet.context.close();

  const landing = await open();
  // The prerendered page has to survive: React replaces the whole tree when it does not match.
  await landing.page.addInitScript(() => {
    new MutationObserver((_, seen) => {
      const first = document.querySelector("#root")?.firstElementChild;
      if (!first) return;
      seen.disconnect();
      Object.assign(window, { prerendered: first });
    }).observe(document, { childList: true, subtree: true });
  });
  await landing.page.goto(origin + "/", { waitUntil: "load" });
  await landing.page.waitForFunction(() => Object.keys(document.querySelector("#root")!).some((key) => key.startsWith("__reactContainer")));
  await landing.page.waitForTimeout(500);
  assert(await landing.page.evaluate(() => (window as unknown as { prerendered: Element }).prerendered === document.querySelector("#root")!.firstElementChild), "the landing page was rendered again");
  assert.deepEqual(landing.errors, []);
  ok("the prerendered landing page hydrates in place, without an error");
} finally {
  await browser.close();
}
