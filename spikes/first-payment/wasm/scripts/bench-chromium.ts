// Chromium benchmark through the repository's Playwright: node_modules/.bin/tsx spikes/first-payment/wasm/scripts/bench-chromium.ts [keys] [messages]
// Loads the self-contained bundle into about:blank. No server and no network.
import { readFileSync } from "node:fs"
import { chromium } from "playwright"

const [keys = 5, messages = 3] = process.argv.slice(2).map(Number)
const bundle = readFileSync(new URL("../build/browser-bench.js", import.meta.url), "utf8")
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  page.on("console", m => console.error(m.text()))
  await page.route("**/*", route => route.abort())
  await page.addScriptTag({ content: bundle, type: "module" })
  await page.waitForFunction(() => typeof window.leanBench === "function")
  const lines = await page.evaluate(([k, m]) => window.leanBench(k, m), [keys, messages] as const)
  console.log(`chromium ${browser.version()}`)
  for (const line of lines) console.log(line)
} finally {
  await browser.close()
}
