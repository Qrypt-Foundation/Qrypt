// Payment notifications for the Hegotá wallet: on an Android phone profile, Settings turns notifications on, the
// browser subscribes through the real push service, and /api/push accepts the subscription signed by the account's
// leanSPHINCS key (no transaction). A subscription with a forged signature is refused. Then notifications go off.
// Needs a dev server: SPONSOR_KEY=… ONBOARD_KEY=… pnpm --filter app exec vite --port 5180 (BLOB_READ_WRITE_TOKEN from .env.local).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { del } from "@vercel/blob";
import { chromium, devices } from "playwright";
import type { Address } from "viem";
import { pushPath } from "../app/src/lib/push-format.ts";
import { ROOT } from "./lib/config.ts";
import { SHOTS, WALLET, create, evidence, shot, step, watch } from "./lib/hegota-wallet-e2e.ts";

process.loadEnvFile(resolve(ROOT, ".env.local"));
const { defaultBrowserType: _ignored, ...android } = devices["Pixel 7"];
const profile = mkdtempSync(join(tmpdir(), "qrypt-push-"));
const context = await chromium.launchPersistentContext(profile, { ...android, channel: "chromium", headless: true });
let stored: string | undefined;
try {
  const errors = watch(context);
  await context.grantPermissions(["notifications"], { origin: new URL(WALLET).origin });
  const p = context.pages()[0] ?? (await context.newPage());
  const { address } = await create(p);
  step("created a wallet", { address });

  await p.getByRole("navigation", { name: "Wallet", exact: true }).getByRole("button", { name: "Settings", exact: true }).click();
  const posted = p.waitForResponse((r) => r.url().endsWith("/api/push") && r.request().method() === "POST", { timeout: 120_000 });
  await p.getByRole("switch", { name: "Payment received" }).click();
  const res = await posted;
  const body = res.request().postDataJSON();
  assert.equal(res.status(), 200, await res.text());
  assert(body.auth?.pk && body.auth?.signature && !("signature" in body), "signed with auth {pk, signature}");
  const endpoint = await p.evaluate(async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.endpoint);
  stored = pushPath(address as Address, endpoint!);
  await p.getByRole("switch", { name: "Payment received", checked: true }).waitFor();
  step("notifications on: /api/push accepted the subscription signed by the account key", {
    status: res.status(),
    pushService: new URL(endpoint!).hostname,
    shot: await shot(p, "push-on"),
  });

  const forged = await p.evaluate(async (record) => {
    const r = await fetch("/api/push", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ record, ts: Date.now(), auth: { pk: "0x" + "11".repeat(36), signature: "0x" + "00".repeat(5646) } }),
    });
    return r.status;
  }, body.record);
  assert(forged === 401 || forged === 403, "forged push registration answered " + forged);
  step("a subscription not signed by the account's key is refused", { status: forged });

  await p.getByRole("switch", { name: "Payment received" }).click();
  await p.waitForFunction(async () => !(await (await navigator.serviceWorker.ready).pushManager.getSubscription()));
  step("notifications off: the browser unsubscribed");
  assert.deepEqual(errors, []);
  writeFileSync(join(SHOTS, "evidence-push.json"), JSON.stringify(evidence, null, 1));
  console.log("PASS push registration; evidence in " + SHOTS);
} finally {
  if (stored) await del(stored).catch(() => undefined);
  await context.close();
  rmSync(profile, { recursive: true, force: true });
}
