import { StrictMode, Suspense, lazy } from "react"
import { createRoot, hydrateRoot } from "react-dom/client"
import { MotionConfig } from "motion/react"

import "./index.css"
import Landing from "@/routes/landing"
import { setKeyStore } from "@/lib/keystore"
import { webVault } from "@/lib/vault/web"

setKeyStore(webVault.keyStore)

/** Every route but the landing page is lazy, so the landing page ships no viem or Falcon code. */
const ROUTES: Record<string, React.LazyExoticComponent<React.ComponentType>> = {
  "/app": lazy(() => import("@/routes/app")),
  "/pay": lazy(() => import("@/routes/app")),
  "/connect": lazy(() => import("@/routes/connect-web")),
  "/dapp": lazy(() => import("@/routes/dapp")),
  "/inspect": lazy(() => import("@/routes/inspect")),
}

const Page = ROUTES[window.location.pathname.replace(/\/+$/, "")]

const root = document.getElementById("root")!
const app = (
  <StrictMode>
    <MotionConfig reducedMotion="user">
      {Page ? (
        <Suspense fallback={null}>
          <Page />
        </Suspense>
      ) : (
        <Landing />
      )}
    </MotionConfig>
  </StrictMode>
)

// dist/index.html ships the landing page prerendered; every other route starts from an empty root.
if (!Page && root.hasChildNodes()) hydrateRoot(root, app)
else createRoot(root).render(app)
