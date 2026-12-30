import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"
import { chainIdHex, network, networkLabel } from "../packages/protocol/src/networks"
import { profile } from "./src/lib/hegota/profile"

/**
 * Builds the extension's pages (popup, fullscreen dashboard, onboarding, dapp approval) from the same `src` as the
 * website into extension/dist, next to the static files (manifest, background worker, content scripts). The site's build
 * runs it again for the download (scripts/pack-extension.mjs).
 */
const PAGES = resolve(import.meta.dirname, "src/extension")

/** Fills the network tokens of the static files (manifest, background worker, in-page provider) from the network record. */
function networkTokens(): Plugin {
  const tokens: Record<string, string> = {
    __QRYPT_RPC_ORIGIN__: new URL(network.rpc).origin,
    __QRYPT_RPC__: network.rpc,
    __QRYPT_CHAIN_ID_HEX__: chainIdHex,
    __QRYPT_CHAIN_ID__: String(network.chainId),
    __QRYPT_NETWORK_LABEL__: networkLabel,
    __QRYPT_PROFILE__: profile,
  }
  let out: string
  return {
    name: "qrypt-extension-network",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      for (const name of ["manifest.json", "background.js", "content.js", "inpage.js"]) {
        const file = resolve(out, name)
        let text = readFileSync(file, "utf8")
        for (const [token, value] of Object.entries(tokens)) text = text.replaceAll(token, value)
        if (text.includes("__QRYPT_")) throw Error(`${name} has an unfilled network token`)
        writeFileSync(file, text)
      }
    },
  }
}

/**
 * The extension reaches Qrypt's API at VITE_API_BASE, www.qrypt.money unless set. A build pointed anywhere else is a test
 * build (for example a local dev server), so its manifest also lists that host; the shipped manifest does not.
 */
function testHost(): Plugin {
  let out: string
  return {
    name: "qrypt-extension-test-host",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir)
    },
    closeBundle() {
      const base = process.env.VITE_API_BASE
      if (!base) return
      const file = resolve(out, "manifest.json")
      const manifest = JSON.parse(readFileSync(file, "utf8"))
      const url = new URL(base)
      manifest.host_permissions.push(`${url.protocol}//${url.hostname}/*`) // match patterns ignore the port
      manifest.name += " (test build)"
      writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n")
    },
  }
}

export default defineConfig({
  root: PAGES,
  base: "",
  publicDir: resolve(import.meta.dirname, "../extension/static"),
  plugins: [react(), tailwindcss(), networkTokens(), testHost()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "./src") } },
  define: {
    "import.meta.env.VITE_API_BASE": JSON.stringify(process.env.VITE_API_BASE ?? "https://www.qrypt.money"),
  },
  build: {
    outDir: resolve(import.meta.dirname, "../extension/dist"),
    emptyOutDir: true,
    // MV3 pages forbid inline scripts; keep everything in files.
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        wallet:resolve(PAGES,"wallet.html"),
        popup: resolve(PAGES, "popup.html"),
        dashboard: resolve(PAGES, "dashboard.html"),
        onboarding: resolve(PAGES, "onboarding.html"),
        approve: resolve(PAGES, "approve.html"),
      },
    },
  },
})
