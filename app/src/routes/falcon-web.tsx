import { useWalletPage } from "@/lib/pwa"
import { webVault } from "@/lib/vault/web"
import { FalconArchive } from "./falcon-archive"
export default function FalconWeb() {
  useWalletPage()
  return <FalconArchive vault={webVault} />
}
