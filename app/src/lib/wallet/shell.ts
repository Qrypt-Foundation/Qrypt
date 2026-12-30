import type { ReactNode } from "react"
import type { View, WalletDriver } from "./driver"

export type Section = "portfolio" | "send" | "swap" | "activity" | "settings" | "hood" | "phrase" | "rotate"

/** What the account menu, the unlock screen and the error screen offer besides opening an account. */
export type RecoveryAction = "phrase" | "passkey" | "remove"

/** Every way to leave the open account: the other saved accounts, a new one, the full-page wallet and the Falcon demo. */
export type AccountMenu = {
  current: number
  saved: readonly number[]
  accountHref: (n: number) => string
  /** Account N+1 from the open wallet's recovery phrase, then opens it. Set only when the open account is saved. */
  add?: () => Promise<void>
  /** Restore with the phrase or a passkey, or remove this wallet from the device. Each opens a dialog. Not set for archives. */
  recovery?: { passkey: boolean; remove: boolean; open: (action: RecoveryAction) => void }
  /** The toolbar popup links to the full-page wallet. */
  fullWalletHref?: string
  archiveHref: string
  archive: boolean
  falconHref: string
  /** Switching accounts locks the open one first. */
  leave: () => void
}

export interface DriverShellProps {
  view: View
  driver: WalletDriver
  section: Section
  go: (section: Section) => void
  lock: () => void
  refresh: () => void
  busy: boolean
  accounts: AccountMenu
  portfolio: ReactNode
  actions: ReactNode
  activity: ReactNode
  settings: ReactNode
  inspector: ReactNode
  status: ReactNode
  receive: () => void
  /** Sends the account a little test ETH. */
  testEth: () => void
  prefill: (request: import("@/lib/payment-request").PaymentRequest) => void
}
