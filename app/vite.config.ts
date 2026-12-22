import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

const ROOT = resolve(import.meta.dirname, "..")

/** Loads KEY=VALUE lines (from `vercel env pull`) without overriding what's already set. */
function loadEnvFile(file: string) {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)="?(.*?)"?$/)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}

/** Serves api/*.ts under `vite dev` with the same Web handlers Vercel deploys (GET/POST/PUT exports). */
function devApi(): Plugin {
  return {
    name: "qrypt-dev-api",
    configureServer(server) {
      loadEnvFile(resolve(ROOT, ".env.local"))
      server.middlewares.use("/api", async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost")
        const name = url.pathname.replace(/^\/+|\/+$/g, "")
        if (!/^[a-z-]+$/.test(name) || !existsSync(resolve(import.meta.dirname, `api/${name}.ts`))) return next()
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const handlers = await server.ssrLoadModule(`/api/${name}.ts`)
        const handler = handlers[req.method ?? "GET"]
        if (!handler) {
          res.statusCode = 405
          return res.end()
        }
        const hasBody = req.method !== "GET" && req.method !== "HEAD"
        // Forward the caller's headers like Vercel does (functions read e.g. x-qrypt-test-key), minus hop-by-hop ones.
        const headers = new Headers({ "content-type": "application/json" })
        for (const [key, value] of Object.entries(req.headers)) {
          if (value === undefined || ["host", "connection", "content-length", "transfer-encoding"].includes(key)) continue
          headers.set(key, Array.isArray(value) ? value.join(", ") : value)
        }
        const response: Response = await handler(
          new Request(`http://localhost/api/${name}${url.search}`, {
            method: req.method,
            body: hasBody ? Buffer.concat(chunks) : undefined,
            headers,
          }),
        )
        res.statusCode = response.status
        res.setHeader("content-type", response.headers.get("content-type") ?? "application/json")
        res.end(await response.text())
      })
    },
  }
}

/** The figures the landing page quotes, read at build time from what the reference client measured. A missing one fails the build. */
function measured() {
  const report = JSON.parse(readFileSync(resolve(ROOT, "spikes/hegota-client/evidence/tx-v3-report.json"), "utf8"))
  const shape = (...names: string[]) => {
    const found = names.map((name) => report.shapes.find((s: { name: string }) => s.name === name)).find(Boolean)
    if (!found) throw Error(`tx-v3-report.json has no ${names.join(" or ")} shape for the landing page`)
    return found
  }
  const payment = shape("station")
  return {
    paymentGas: Number(payment.gasUsed),
    prefixGas: Number(payment.prefixExecution),
    repayUsdc: Number(payment.repay) / 1e6,
    rotationGas: Number(shape("station-rotation", "sponsored-rotation").gasUsed),
  }
}

export default defineConfig({
  define: { __MEASURED__: JSON.stringify(measured()) },
  plugins: [react(), tailwindcss(), devApi()],
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    fs: { allow: [ROOT] },
  },
})
