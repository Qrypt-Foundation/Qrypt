// Runs after `vite build`: renders the landing page into dist/index.html and keeps the empty shell as dist/app.html
// for every other route (see vercel.json).
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "vite"

const app = resolve(import.meta.dirname, "..")
const dist = resolve(app, "dist")
const ssrDir = resolve(app, "node_modules/.tmp/landing-ssr")
const EMPTY_ROOT = '<div id="root"></div>'

await build({
  root: app,
  logLevel: "warn",
  publicDir: false,
  build: { ssr: resolve(app, "src/entry-landing.tsx"), outDir: ssrDir, emptyOutDir: true },
})

const { renderLanding } = await import(pathToFileURL(resolve(ssrDir, "entry-landing.js")).href)
rmSync(ssrDir, { recursive: true, force: true })

const shell = readFileSync(resolve(dist, "index.html"), "utf8")
if (!shell.includes(EMPTY_ROOT)) throw new Error("dist/index.html has no empty #root to prerender into")
copyFileSync(resolve(dist, "index.html"), resolve(dist, "app.html"))
writeFileSync(resolve(dist, "index.html"), shell.replace(EMPTY_ROOT, `<div id="root">${renderLanding()}</div>`))
