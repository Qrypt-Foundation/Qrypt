import type { ReactNode } from "react"
import type { View, WalletDriver } from "./driver"

export type Section = "portfolio" | "send" | "swap" | "activity" | "settings" | "hood" | "backup" | "rotate"

export interface DriverShellProps {
  view: View
  driver: WalletDriver
  section: Section
  go: (section: Section) => void
  lock: () => void
  refresh: () => void
  busy: boolean
  accounts: ReactNode
  portfolio: ReactNode
  actions: ReactNode
  activity: ReactNode
  settings: ReactNode
  inspector: ReactNode
  status: ReactNode
  receive: () => void
  prefill: (request: import("@/lib/payment-request").PaymentRequest) => void
}
