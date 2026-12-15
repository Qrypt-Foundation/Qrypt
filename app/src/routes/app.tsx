import { lazy, useEffect } from "react"
import { registerServiceWorker, useDarkWallet } from "@/lib/pwa"
import { webVault } from "@/lib/vault/web"
const Wallet = lazy(() => import("./wallet"))
const Falcon = lazy(() =>
  import("./falcon-archive").then((m) => ({ default: m.FalconArchive }))
)
export default function AppPage() {
  useDarkWallet()
  useEffect(registerServiceWorker, [])
  if (new URLSearchParams(location.search).get("profile") === "falcon")
    return <Falcon vault={webVault} />
  return <Wallet />
}
