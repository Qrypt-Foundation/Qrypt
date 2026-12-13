import { StrictMode, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { MotionConfig } from "motion/react"
import { setKeyStore } from "@/lib/keystore"
import { vaultKeyStore } from "./vault"
import "@/index.css"

/** Every extension page: the vault is the key store, dark theme. */
export async function mount(page: ReactNode) {
  setKeyStore(vaultKeyStore)
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">{page}</MotionConfig>
    </StrictMode>,
  )
}

export const openFullscreen = (hash = "") => chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${hash}`) })
export const openOnboarding = () => chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html") })
