import { useState, type ReactNode } from "react"
import {
  ActivityIcon,
  ArrowLeftRightIcon,
  CpuIcon,
  DownloadIcon,
  DropletIcon,
  KeyRoundIcon,
  ChevronsUpDownIcon,
  LockIcon,
  PinIcon,
  PinOffIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  SettingsIcon,
  ShieldCheckIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react"
import { DeveloperPreview } from "@/components/brand/developer-preview"
import { LogoMark } from "@/components/brand/logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Toggle } from "@/components/ui/toggle"
import { AccountAvatar, AccountSwitcher } from "@/components/wallet/account-switcher"
import { useMediaQuery } from "@/hooks/use-media-query"
import { short, units } from "@/lib/format"
import { BRAND } from "@/lib/site"
import type { DriverShellProps, Section } from "@/lib/wallet/shell"

type NavItem = { id: Section; label: string; icon: LucideIcon }

const WALLET_NAV: NavItem[] = [
  { id: "portfolio", label: "Portfolio", icon: WalletIcon },
  { id: "send", label: "Send", icon: SendIcon },
  { id: "swap", label: "Swap", icon: ArrowLeftRightIcon },
  { id: "activity", label: "Activity", icon: ActivityIcon },
  { id: "hood", label: "Under the hood", icon: CpuIcon },
]

const KEY_NAV: NavItem[] = [
  { id: "backup", label: "Backup", icon: DownloadIcon },
  { id: "rotate", label: "Rotate key", icon: KeyRoundIcon },
  { id: "settings", label: "Settings", icon: SettingsIcon },
]

const TITLES: Record<Section, string> = Object.fromEntries(
  [...WALLET_NAV, ...KEY_NAV].map((s) => [s.id, s.label])
) as Record<Section, string>

const PIN_KEY = "qrypt.pinHood"

/**
 * Desktop chrome for the driver-backed wallet: sidebar, header, section layout and
 * the pinnable inspector. The parent owns state, sections and dialogs and hands in
 * every body node; this component only decides where each one goes.
 */
export function DriverDashboard({
  view,
  driver,
  section,
  go,
  lock,
  refresh,
  busy,
  accounts,
  portfolio,
  actions,
  activity,
  settings,
  inspector,
  status,
  receive,
}: DriverShellProps) {
  const [pinned, setPinned] = useState(() => localStorage.getItem(PIN_KEY) === "1")
  const wide = useMediaQuery("(min-width: 1280px)")
  const pin = (on: boolean) => {
    localStorage.setItem(PIN_KEY, on ? "1" : "0")
    setPinned(on)
  }
  // Pinned, the inspector sits beside every other section on wide screens.
  const besideHood = pinned && wide && section !== "hood"
  const lead = view.holdings.find((h) => h.balance !== null)

  const pinToggle = (
    <Toggle variant="outline" size="sm" pressed={pinned} onPressedChange={pin} aria-label="Keep open beside wallet">
      {pinned ? <PinOffIcon data-icon="inline-start" /> : <PinIcon data-icon="inline-start" />}
      {pinned ? "Unpin" : "Keep open beside wallet"}
    </Toggle>
  )

  const body = (() => {
    switch (section) {
      case "portfolio":
        return (
          <div className="flex max-w-3xl min-w-0 flex-col gap-6">{portfolio}</div>
        )
      case "send":
      case "swap":
      case "rotate":
      case "backup":
        return <div className="flex min-w-0 flex-col gap-6">{actions}</div>
      case "activity":
        return activity
      case "hood":
        return <div className="rounded-2xl border bg-lattice p-6">{inspector}</div>
      case "settings":
        return (
          <div className="flex max-w-3xl min-w-0 flex-col gap-6">{settings}</div>
        )
    }
  })()

  return (
    <div className="flex min-h-svh bg-background text-foreground">
      <aside className="sticky top-0 flex h-svh w-72 shrink-0 flex-col gap-6 overflow-y-auto border-r p-5">
        <div className="flex items-center gap-2">
          <LogoMark className="size-7" />
          <span className="text-lg font-semibold tracking-tight">{BRAND}</span>
          <Badge variant="success" className="ml-1">
            post-quantum
          </Badge>
        </div>

        <AccountSwitcher
          menu={accounts}
          trigger={
            <button
              type="button"
              aria-label={"Account " + accounts.current + ", switch account"}
              className="flex flex-col gap-1 rounded-xl bg-muted p-3 text-left outline-none hover:bg-muted/70 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-popup-open:bg-muted/70"
            >
              <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <AccountAvatar n={accounts.current} />
                  Account {accounts.current}
                  <ChevronsUpDownIcon className="size-3.5 text-muted-foreground" />
                </span>
                {view.legacy ? (
                  <Badge variant="outline">earlier</Badge>
                ) : view.state.active ? (
                  <Badge variant="success">
                    <ShieldCheckIcon data-icon="inline-start" />
                    active
                  </Badge>
                ) : (
                  <Badge variant="outline">not activated</Badge>
                )}
              </span>
              <span className="font-mono text-sm">{short(view.account.address, 6)}</span>
              <span className="text-sm tabular-nums">
                {view.legacy || !lead
                  ? `${units(view.state.funds, 18)} ETH`
                  : lead.balance !== null
                    ? `${units(lead.balance, lead.decimals)} ${lead.symbol}`
                    : "…"}
              </span>
            </button>
          }
        />

        <nav aria-label="Wallet" className="flex flex-col gap-1">
          <NavList busy={busy} items={WALLET_NAV.filter((s) => !view.legacy || s.id !== "swap")} section={section} go={go} />
          <Separator className="my-2" />
          <NavList busy={busy} items={KEY_NAV.filter((s) => !view.legacy || s.id !== "rotate")} section={section} go={go} />
        </nav>

        <div className="mt-auto flex flex-col gap-3">
          <Badge variant="outline" className="gap-1.5 self-start">
            <span className="size-1.5 animate-pulse rounded-full bg-success" />
            {driver.network.label}
            <span className="font-mono text-muted-foreground tabular-nums">#{view.state.block}</span>
          </Badge>
          <span className="truncate text-xs text-muted-foreground">Signed with {driver.signature}</span>
          {!driver.archive && (
            <Button
              variant="outline"
              nativeButton={false}
              render={<a href={driver.network.faucet} target="_blank" rel="noreferrer" />}
            >
              <DropletIcon data-icon="inline-start" />
              Get test ETH
            </Button>
          )}
          <Button variant="outline" onClick={lock} aria-label="Lock wallet">
            <LockIcon data-icon="inline-start" />
            Lock
          </Button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 gap-6 p-8">
        <div className="@container flex min-w-0 flex-1 justify-center">
          <div className="flex w-full max-w-5xl flex-col gap-6">
            <header className="flex flex-wrap items-center justify-between gap-4">
              <h1 className="text-2xl font-semibold tracking-tight">{TITLES[section]}</h1>
              <div className="flex items-center gap-2">
                <DeveloperPreview />
                {section === "hood" && wide && pinToggle}
                {section === "portfolio" && (
                  <Button variant="outline" size="sm" onClick={receive}>
                    <QrCodeIcon data-icon="inline-start" />
                    Receive
                  </Button>
                )}
                <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={busy} aria-label="Refresh balance">
                  {busy ? <Spinner /> : <RefreshCwIcon />}
                </Button>
              </div>
            </header>
            {status}
            {body}
          </div>
        </div>
        {besideHood && (
          <section
            aria-label="Under the hood"
            className="sticky top-8 flex max-h-[calc(100svh-4rem)] w-[min(44%,640px)] shrink-0 flex-col gap-3"
          >
            <div className="flex justify-end">{pinToggle}</div>
            <div className="min-h-0 overflow-y-auto rounded-2xl border bg-lattice p-6">{inspector}</div>
          </section>
        )}
      </main>
    </div>
  )
}

function NavList({
  items,
  section,
  go,
  busy,
}: {
  busy: boolean
  items: NavItem[]
  section: Section
  go: (section: Section) => void
}): ReactNode {
  return items.map((s) => (
    <Button
      key={s.id}
      disabled={busy}
      variant={section === s.id ? "secondary" : "ghost"}
      className="justify-start"
      aria-current={section === s.id ? "page" : undefined}
      onClick={() => go(s.id)}
    >
      <s.icon data-icon="inline-start" />
      {s.label}
    </Button>
  ))
}
