import { popupChannel } from "@/lib/connect/channel"
import { LeanConnect } from "./lean-connect"
import { useDarkWallet } from "@/lib/pwa"
const channel = popupChannel()
export default function WebConnect() {
  useDarkWallet()
  return <LeanConnect channel={channel} />
}
