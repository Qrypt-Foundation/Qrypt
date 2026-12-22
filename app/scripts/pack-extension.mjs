// The last step of `pnpm build`: builds the extension from the same source and network as the site and zips it into dist,
// where the landing page links to it. Nothing packed is committed, so the site cannot serve an extension from other code.
//   node app/scripts/pack-extension.mjs [out.zip]     default app/dist/qrypt-extension.zip
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { zipSync } from "fflate"
import { build } from "vite"

const app = resolve(import.meta.dirname, "..")
const out = process.argv[2] ? resolve(process.argv[2]) : resolve(app, "dist/qrypt-extension.zip")
// Not extension/dist: that may hold a test build that a suite is about to load.
const staging = resolve(app, "node_modules/.tmp/extension")

// Set, it makes a test build that talks to another host (vite.extension.config.ts), which must never be offered for download.
delete process.env.VITE_API_BASE
await build({ configFile: resolve(app, "vite.extension.config.ts"), logLevel: "warn", build: { outDir: staging } })

const files = readdirSync(staging, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
  .map((entry) => join(entry.parentPath, entry.name))
  .sort()
// One fixed time, so the same source gives the same bytes. Zip has no time zone and starts in 1980.
const mtime = new Date(1980, 0, 1)
const zip = zipSync(Object.fromEntries(files.map((file) => [relative(staging, file).replaceAll("\\", "/"), readFileSync(file)])), { mtime, level: 9 })

const manifest = JSON.parse(readFileSync(join(staging, "manifest.json"), "utf8"))
rmSync(staging, { recursive: true, force: true })
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, zip)
console.log(`${out}: extension ${manifest.version}, ${files.length} files, ${zip.length} bytes, for ${manifest.host_permissions.join(" and ")}`)
