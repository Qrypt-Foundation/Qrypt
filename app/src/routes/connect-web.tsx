import { slots } from "@/lib/wallet/registry"
import { popupChannel } from "@/lib/connect/channel"
import { LeanConnect } from "./lean-connect"
import { WebVaultGate } from "@/components/vault/web-vault-gate"
import { useDarkWallet } from "@/lib/pwa"
import ConnectPage from "@/routes/connect"

const lean = slots().length ? popupChannel() : null

/** The website's approval popup: unlock first, then the shared approval screen. */
export default function WebConnect() {
  useDarkWallet()
  if (lean) return <LeanConnect channel={lean} />
  return (
    <WebVaultGate>
      <ConnectPage />
    </WebVaultGate>
  )
}
