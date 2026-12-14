import { useEffect, useState } from "react"
import { ExternalLinkIcon } from "lucide-react"
import { LogoMark } from "@/components/brand/logo"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { useVaultState } from "@/components/vault/use-vault"
import { openWallet } from "@/lib/wallet/registry"
import WalletPage from "@/routes/wallet"

/** The popup's own page. Anything else is a full page and opens in a tab, so the popup never turns into one. */
export const POPUP = "popup.html"
export const FALCON_POPUP = POPUP + "?profile=falcon"

const openTab = (path: string) => chrome.tabs.create({ url: chrome.runtime.getURL(path) }).then(() => window.close())

/**
 * The toolbar popup's default wallet: the leanSPHINCS WalletPage. Setup (create, passkey recovery, restore from a file)
 * runs in a wallet.html tab, because the popup closes on focus loss and file pickers, and a half-finished setup would go
 * with it. The sealed vault lives in the extension origin's localStorage, so the popup sees the tab's result at once; the
 * unlocked key lives in the popup's sessionStorage, so closing the popup locks.
 */
export function LeanPopup() {
  const [wallet] = useState(() => openWallet(new URLSearchParams(location.search)))
  useOpenPagesInTabs()
  return <div className="h-full overflow-y-auto">{wallet ? <Gate vault={wallet.driver.vault} /> : <WalletPage />}</div>
}

function Gate({ vault }: { vault: NonNullable<ReturnType<typeof openWallet>>["driver"]["vault"] }) {
  const state = useVaultState(vault)
  if (state === null) return <Skeleton className="m-6 h-40" />
  if (state === "none") return <SetupInTab />
  return <WalletPage />
}

function SetupInTab() {
  return (
    <Empty className="h-full">
      <EmptyHeader>
        <EmptyMedia>
          <LogoMark className="size-12" />
        </EmptyMedia>
        <EmptyTitle>Create your Qrypt wallet</EmptyTitle>
        <EmptyDescription>
          Set up your Hegotá wallet in a tab so closing this popup cannot interrupt it. It appears here when you are done.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="link" onClick={() => void openTab("wallet.html?profile=daisugi")}>
          Daisugi backups
        </Button>
        <Button onClick={() => void openTab("wallet.html" + location.search)}>
          <ExternalLinkIcon data-icon="inline-end" />
          Set up in a tab
        </Button>
        <Button variant="link" size="sm" nativeButton={false} render={<a href={FALCON_POPUP} />}>
          Falcon archive
        </Button>
      </EmptyContent>
    </Empty>
  )
}

/**
 * WalletPage links assume a tab: wallet.html, dashboard.html, the explorer. In the popup, a plain link to anything other
 * than popup.html opens in a tab instead of navigating the popup. Links with a target or a download keep their behavior.
 */
function useOpenPagesInTabs() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.("a[href]")
      if (!(a instanceof HTMLAnchorElement) || a.hasAttribute("download") || (a.target && a.target !== "_self")) return
      const url = new URL(a.href, location.href)
      if (url.protocol === "blob:" || url.protocol === "data:" || url.protocol === "javascript:") return
      const internal = url.origin === location.origin
      if (internal && url.pathname === "/" + POPUP) return
      if (internal && url.pathname === location.pathname && url.search === location.search) return
      e.preventDefault()
      void (internal ? openTab(url.pathname.slice(1) + url.search + url.hash) : chrome.tabs.create({ url: url.href }))
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [])
}
