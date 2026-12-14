import { lazy, useEffect } from "react"
import { registerServiceWorker, useDarkWallet } from "@/lib/pwa"
import { webVault } from "@/lib/vault/web"
const Wallet = lazy(() => import("./wallet"))
const Falcon = lazy(() => import("./falcon-archive").then((m) => ({ default: m.FalconArchive })))
export default function AppPage() {
  useDarkWallet()
  useEffect(registerServiceWorker, [])
  if (location.pathname.replace(/\/+$/, "") === "/pay")
    return (
      <main className="mx-auto grid max-w-md gap-4 p-8">
        <h1>Daisugi payment link</h1>
        <p>This link is for a retired network. Ask the recipient for a Hegotá address before paying.</p>
        <a className="underline" href="/app">
          Open Hegotá
        </a>
      </main>
    )
  if (new URLSearchParams(location.search).get("profile") === "falcon") return <Falcon vault={webVault} />
  return <Wallet />
}
