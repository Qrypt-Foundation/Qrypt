// The last step of Vercel's build command: turns every function in api/ into one file, so that a cold start loads that
// file instead of the hundreds of modules it is made of.
//
// It rewrites api/<name>.ts into a thin entry on api-dist/<name>.mjs, after the sources were type-checked. Vercel picks the
// functions before the build and packs them after it, so the entries keep the names and the `config` of the sources. That
// is for a checkout that is thrown away: anywhere but on a build server nothing is touched, and the functions ship unbundled.
import { readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"

/** Bundles modules of `app`/api into `outdir`, everything but Node's own modules included. */
export const bundle = (app, names, outdir, options) =>
  build({
    absWorkingDir: app,
    entryPoints: names.map((name) => `api/${name}.ts`),
    outdir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: true,
    sourcesContent: false,
    // Some dependencies are CommonJS and call require() for Node's own modules.
    banner: { js: 'import { createRequire as bundleRequire } from "node:module"; const require = bundleRequire(import.meta.url);' },
    logLevel: "warning",
    ...options,
  })

/** Vercel makes a function of every file in api/ whose name does not start with an underscore. */
const functionsIn = (app) => readdirSync(join(app, "api")).filter((f) => /^[^_.].*\.ts$/.test(f)).map((f) => f.slice(0, -3))

async function main() {
  const app = resolve(import.meta.dirname, "..")
  // Vercel builds in /vercel/path0, and sets CI unless the project hides the system variables.
  if (!process.env.CI && !app.startsWith("/vercel/")) return console.log("Not on a build server: the API functions stay as they are.")
  const names = functionsIn(app)
  const outdir = join(app, "api-dist")
  rmSync(outdir, { recursive: true, force: true })
  await bundle(app, names, outdir)
  // Loading each one runs its checks, such as deployment.ts's, before any source is replaced.
  const loaded = await Promise.all(names.map((name) => import(pathToFileURL(join(outdir, `${name}.mjs`)))))
  names.forEach((name, i) => {
    const entry = [
      "// @ts-nocheck",
      ...(loaded[i].config ? [`export const config = ${JSON.stringify(loaded[i].config)}`] : []),
      `export * from "../api-dist/${name}.mjs"`,
      "// Vercel ships the files it sees named, and stack traces need this one.",
      `new URL("../api-dist/${name}.mjs.map", import.meta.url)`,
    ]
    writeFileSync(join(app, "api", `${name}.ts`), entry.join("\n") + "\n")
  })
  console.log(`API functions bundled: ${names.join(", ")}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
