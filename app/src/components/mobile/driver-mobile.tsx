import { useState, type ReactNode } from "react"
import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ArrowUpFromLineIcon,
  CpuIcon,
  DropletIcon,
  HistoryIcon,
  HouseIcon,
  KeyRoundIcon,
  ChevronDownIcon,
  LockIcon,
  RefreshCwIcon,
  ScanLineIcon,
  SettingsIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react"
import { DeveloperPreview } from "@/components/brand/developer-preview"
import { LogoMark } from "@/components/brand/logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { AccountAvatar, AccountSwitcher } from "@/components/wallet/account-switcher"
import { short } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { DriverShellProps, Section } from "@/lib/wallet/shell"
import { ScanScreen } from "./scan-screen"

/** Page padding that clears the notch and home indicator when installed (viewport-fit=cover). */
const GUTTER = "px-[max(1rem,env(safe-area-inset-left))]"

const TITLES: Record<Section, string> = {
  portfolio: "Wallet",
  send: "Send",
  swap: "Swap",
  activity: "Activity",
  settings: "Settings",
  hood: "Under the hood",
  phrase: "Recovery phrase",
  rotate: "Rotate key",
}

/** Sections whose body is the parent's action form. */
const ACTION_SECTIONS: readonly Section[] = ["send", "swap", "rotate", "phrase"]

const TABS: { section: Section; label: string; icon: LucideIcon }[] = [
  { section: "portfolio", label: "Home", icon: HouseIcon },
  { section: "send", label: "Send", icon: ArrowUpFromLineIcon },
  { section: "swap", label: "Swap", icon: ArrowLeftRightIcon },
  { section: "activity", label: "Activity", icon: HistoryIcon },
  { section: "settings", label: "Settings", icon: SettingsIcon },
]

/** Sections reached from settings (and the portfolio), not the tab bar. */
const MORE: { section: Section; title: string; description: string; icon: LucideIcon }[] = [
  { section: "phrase", title: "Recovery phrase", description: "Read, replace or save your 24 words", icon: ShieldCheckIcon },
  {
    section: "rotate",
    title: "Rotate key",
    description: "Move the account to a fresh post-quantum key",
    icon: KeyRoundIcon,
  },
  {
    section: "hood",
    title: "Under the hood",
    description: "Signing method, account and transaction inspector",
    icon: CpuIcon,
  },
]

/**
 * The phone and extension-popup chrome around the shared wallet bodies: a header with the account,
 * refresh, scan and lock; the status once; the section body; and a thumb-reachable tab bar.
 * The parent owns every body node, every action and the Receive dialog.
 */
export function DriverMobile({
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
  prefill,
}: DriverShellProps) {
  const [scanning, setScanning] = useState(false)
  const navigate = (next: Section) => {
    setScanning(false)
    go(next)
  }
  const back = scanning ? () => setScanning(false) : section !== "portfolio" ? () => navigate("portfolio") : undefined

  let body: ReactNode
  if (scanning)
    body = (
      <ScanScreen
        chainId={driver.network.chainId}
        decimals={(address) => view.holdings.find((t) => t.address.toLowerCase() === address.toLowerCase())?.decimals}
        onResult={(req) => {
          setScanning(false)
          prefill(req)
        }}
      />
    )
  else if (ACTION_SECTIONS.includes(section))
    body = (
      <div className="flex flex-col gap-4">
        {section === "send" && (
          <Button disabled={busy} variant="outline" onClick={() => setScanning(true)}>
            <ScanLineIcon data-icon="inline-start" />
            Scan a QR code to pay
          </Button>
        )}
        {actions}
      </div>
    )
  else if (section === "portfolio")
    body = (
      <div className="flex flex-col gap-6">
        {portfolio}
        <Separator />
        <Button variant="ghost" className="self-center rounded-full" onClick={() => navigate("hood")}>
          <CpuIcon data-icon="inline-start" />
          Under the hood
        </Button>
      </div>
    )
  else if (section === "activity") body = activity
  else if (section === "hood") body = <div className="dark rounded-2xl bg-lattice p-4">{inspector}</div>
  else
    body = (
      <div className="flex flex-col gap-6">
        <ItemGroup className="gap-2">
          {MORE.filter((t) => !view.legacy || t.section !== "rotate").map(({ section: target, title, description, icon: Icon }) => (
            <Item key={target} variant="outline" render={<button type="button" onClick={() => navigate(target)} />}>
              <ItemMedia variant="icon">
                <Icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{title}</ItemTitle>
                <ItemDescription>{description}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
          {!driver.archive && (
            <Item
              variant="outline"
              render={<a href={driver.network.faucet} target="_blank" rel="noreferrer" />}
            >
              <ItemMedia variant="icon">
                <DropletIcon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>Get test ETH</ItemTitle>
                <ItemDescription>Open the {driver.network.label} faucet</ItemDescription>
              </ItemContent>
            </Item>
          )}
        </ItemGroup>
        {settings}
        <Button variant="outline" onClick={lock}>
          <LockIcon data-icon="inline-start" />
          Lock Qrypt
        </Button>
      </div>
    )

  return (
    <div className="flex min-h-svh justify-center bg-background">
      <div className="flex w-full max-w-md flex-col">
        <header
          className={cn(
            "sticky top-0 z-10 flex items-center gap-2 border-b bg-background/95 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 backdrop-blur",
            GUTTER
          )}
        >
          {back ? (
            <Button variant="ghost" size="icon" aria-label="Back to home" onClick={back}>
              <ArrowLeftIcon />
            </Button>
          ) : (
            <LogoMark className="size-6" />
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <h1 className="truncate text-base font-semibold">
              {scanning || section !== "portfolio" ? (
                scanning ? "Scan to pay" : TITLES[section]
              ) : (
                <AccountSwitcher
                  menu={accounts}
                  trigger={
                    <button type="button" className="flex max-w-full items-center gap-1.5 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
                      <AccountAvatar n={accounts.current} />
                      <span className="truncate">Account {accounts.current}</span>
                      <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                  }
                />
              )}
            </h1>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <button
                type="button"
                className="shrink-0 text-left font-mono text-xs text-muted-foreground hover:text-foreground"
                aria-label="Receive to this account"
                onClick={receive}
              >
                {short(view.account.address, 3)}
              </button>
              <DeveloperPreview className="h-[18px] shrink-0 px-1.5 text-[11px]" />
            </div>
          </div>
          <Badge variant="outline" className="hidden min-[420px]:inline-flex">
            {driver.network.label}
          </Badge>
          <Button variant="ghost" size="icon" disabled={busy} aria-label="Scan to pay" onClick={() => setScanning(true)}>
            <ScanLineIcon />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Refresh balance" onClick={refresh} disabled={busy}>
            {busy ? <Spinner /> : <RefreshCwIcon />}
          </Button>
          <Button variant="ghost" size="icon" aria-label="Lock wallet" onClick={lock}>
            <LockIcon />
          </Button>
        </header>

        <main className={cn("flex flex-1 flex-col gap-4 pt-4 pb-28", GUTTER)}>
          {status}
          {body}
        </main>

        <nav
          aria-label="Wallet"
          className="fixed inset-x-0 bottom-0 z-10 flex justify-center border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
        >
          <div className={cn("grid w-full max-w-md", view.legacy ? "grid-cols-4" : "grid-cols-5")}>
            {TABS.filter((t) => !view.legacy || t.section !== "swap").map(({ section: target, label, icon: Icon }) => {
              const current = !scanning && section === target
              return (
                <Button
                  key={target}
                  disabled={busy}
                  variant="ghost"
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "h-16 flex-col gap-1 rounded-none text-xs",
                    current ? "text-foreground" : "text-muted-foreground"
                  )}
                  onClick={() => navigate(target)}
                >
                  <Icon />
                  {label}
                </Button>
              )
            })}
          </div>
        </nav>
      </div>
    </div>
  )
}
