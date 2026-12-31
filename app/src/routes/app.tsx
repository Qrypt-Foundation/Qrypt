import { useWalletPage } from "@/lib/pwa"
import Wallet from "./wallet"
export default function AppPage() {
  useWalletPage()
  return <Wallet />
}
