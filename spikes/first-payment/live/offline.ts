import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"
import { build } from "../../../app/node_modules/vite/dist/node/index.js"
import { path } from "./local.ts"
import type { check } from "./browser.ts"
import type { Profile } from "./profile.ts"

export async function offline(profile: Profile, nonce: bigint, base: bigint, tip: bigint, probe = false) {
  const bundle = await build({
    configFile: false,
    publicDir: false,
    logLevel: "error",
    envFile: false,
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL("browser.ts", import.meta.url)),
        name: "FirstPayment",
        formats: ["iife"],
      },
    },
  })
  const output = Array.isArray(bundle) ? bundle[0] : bundle
  if (!("output" in output) || output.output.length !== 1 || output.output[0].type !== "chunk")
    throw Error("Unexpected signer bundle")
  const browser = await chromium.launch({ channel: "chromium", headless: true })
  try {
    const context = await browser.newContext({ serviceWorkers: "block", offline: true })
    const page = await context.newPage()
    const origin = "https://offline.invalid/"
    let requests = 0
    await context.route("**/*", (route) => {
      requests++
      if (requests === 1 && route.request().url() === origin)
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline'\">",
        })
      return route.abort()
    })
    await page.goto(origin)
    await page.addScriptTag({ content: output.output[0].code })
    const result = await page.evaluate(
      (input: Parameters<typeof check>[0]) =>
        (window as unknown as { FirstPayment: { check: typeof check } }).FirstPayment.check(input),
      {
        files: {
          lean: readFileSync(path("lean.json"), "utf8"),
          falcon: readFileSync(path("falcon.json"), "utf8"),
        },
        key: Array.from(readFileSync(path("unlock.bin"))),
        profile,
        nonce: String(nonce),
        base: String(base),
        tip: String(tip),
        probe,
      },
    )
    if (requests !== 1) throw Error("Unexpected browser traffic")
    return result
  } finally {
    await browser.close()
  }
}
