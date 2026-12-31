import { StrictMode, type ComponentType } from "react"
import { createRoot, hydrateRoot } from "react-dom/client"
import { MotionConfig } from "motion/react"

import "./index.css"
import Landing from "@/routes/landing"
import LoadFailed from "@/routes/load-failed"
import { setKeyStore } from "@/lib/keystore"
import { webVault } from "@/lib/vault/web"

setKeyStore(webVault.keyStore)

const falcon = new URLSearchParams(window.location.search).get("profile") === "falcon"
const wallet = () => (falcon ? import("@/routes/falcon-web") : import("@/routes/app"))

/**
 * Every route but the landing page loads on demand, so the landing page ships no viem or Falcon code. The page is loaded before
 * the first render, not by Suspense: React holds a finished page back until 300 ms after a fallback was shown.
 */
const ROUTES: Record<string, () => Promise<{ default: ComponentType }>> = {
  "/app": wallet,
  "/pay": wallet,
  "/connect": () => import("@/routes/connect-web"),
  "/dapp": () => import("@/routes/dapp"),
  "/inspect": () => import("@/routes/inspect"),
}

const load = ROUTES[window.location.pathname.replace(/\/+$/, "")]

const root = document.getElementById("root")!
const app = (Page: ComponentType) => (
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <Page />
    </MotionConfig>
  </StrictMode>
)

// dist/index.html ships the landing page prerendered; every other route starts from an empty root.
if (load) {
  const failed = (error: unknown) => {
    reportError(error)
    return { default: LoadFailed }
  }
  void load().catch(failed).then((page) => createRoot(root).render(app(page.default)))
} else if (root.hasChildNodes()) hydrateRoot(root, app(Landing))
else createRoot(root).render(app(Landing))
