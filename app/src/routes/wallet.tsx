import { DriverDashboard } from "@/components/dashboard/driver-dashboard"
import { DriverMobile } from "@/components/mobile/driver-mobile"
import { AssetList } from "@/components/wallet/asset-list"
import { BalanceHero } from "@/components/wallet/balance-hero"
import { useMediaQuery } from "@/hooks/use-media-query"
import type { AccountMenu, Section } from "@/lib/wallet/shell"
import { parsePaymentRequest, type PaymentRequest } from "@/lib/payment-request"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  parseUnits,
  type Address,
} from "viem"
import {
  ArrowUpRight,
  Binary,
  Check,
  ChevronsUpDown,
  Coins,
  Copy,
  Download,
  ExternalLink,
  Eye,
  KeyRound,
  Lock,
  MoveRight,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react"
import { LogoMark, Wordmark } from "@/components/brand/logo"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AccountAvatar,
  AccountSwitcher,
} from "@/components/wallet/account-switcher"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { NotificationsCard } from "@/components/wallet/notifications-card"
import { Spinner } from "@/components/ui/spinner"
import { toast, Toaster } from "@/components/ui/toast"
import { ProtectionChoice } from "@/components/vault/protection-choice"
import { PhraseSetup, PhraseWords } from "@/components/wallet/phrase-setup"
import { PhraseRestoreDialog } from "@/components/wallet/phrase-restore-dialog"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useKeepAlive, useVaultState } from "@/components/vault/use-vault"
import { ReceiveDialog } from "@/components/wallet/receive-dialog"
import { RestoreDialog } from "@/components/wallet/restore-dialog"
import { passkeysAllowedHere } from "@/lib/passkey"
import { openWallet } from "@/lib/wallet/registry"
import type {
  Account,
  Activity,
  Replacement,
  View,
  Review,
  WalletDriver,
} from "@/lib/wallet/driver"
import { short, shortFee } from "@/lib/format"

const extension = location.protocol === "chrome-extension:"
const home = extension ? "wallet.html" : "/app"
const toolbar = extension && location.pathname.endsWith("/popup.html")
const legacy = toolbar
  ? "popup.html?profile=falcon"
  : extension
    ? "dashboard.html"
    : "/app?profile=falcon"
/** The inspector is a website page; the extension opens it on the public site. */
const inspector = (hash?: string) =>
  (extension ? "https://www.qrypt.money/inspect" : "/inspect") +
  (hash ? "?network=hegota&tx=" + hash : "")
const inspectorTarget = extension ? { target: "_blank", rel: "noreferrer" } : {}
const kindLabel = (kind: Activity["kind"]) =>
  ({
    rotate: "Key change",
    sweep: "Phrase change",
    swap: "Swap",
    mint: "Test tokens",
    sign: "App signature",
    move: "Move",
    send: "Payment",
  })[kind]
/** A pay link (/pay?to=…) opens the wallet with the payment filled in. */
const payRequest = () =>
  location.pathname.replace(/\/+$/, "") === "/pay"
    ? parsePaymentRequest(location.href)
    : null
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Could not complete this action."
export default function WalletPage() {
  const [wallet] = useState(() =>
    openWallet(new URLSearchParams(location.search))
  )
  if (!wallet)
    return (
      <main className="p-8 text-center">
        Unsupported account or network.{" "}
        <a className="underline" href={home}>
          Open Qrypt
        </a>
      </main>
    )
  return <Wallet {...wallet} />
}
function Wallet({
  number,
  driver,
  slots,
}: NonNullable<ReturnType<typeof openWallet>>) {
  const { vault, network } = driver
  const saved = slots()
  const base = home + (driver.archive ? "?profile=daisugi&" : "?")
  const accounts: AccountMenu = {
    current: number,
    saved,
    accountHref: (n) => base + "account=" + n,
    add:
      saved.includes(number) && driver.addAccount
        ? async () => {
            const slot = await driver.addAccount!()
            void vault.lock()
            const target = base + "account=" + slot
            if (toolbar)
              void chrome.tabs
                .create({ url: chrome.runtime.getURL(target) })
                .then(() => window.close())
            else location.href = target
          }
        : undefined,
    fullWalletHref: toolbar ? home + location.search : undefined,
    archiveHref: driver.archive ? home : home + "?profile=daisugi",
    archive: !!driver.archive,
    falconHref: legacy,
    leave: () => void vault.lock(),
  }
  const state = useVaultState(vault)
  useKeepAlive(vault, state === "unlocked")
  const [recovering, setRecovering] = useState(false)
  const [failure, setFailure] = useState("")
  const [restore, setRestore] = useState(false)
  const [archiveRestore, setArchiveRestore] = useState(false)
  const [creating, setCreating] = useState<"phrase" | "protect">()
  const [phrase, setPhrase] = useState("")
  if (!state) return null
  if (state === "locked")
    return (
      <UnlockScreen
        vault={vault}
        alternative={
          <AccountSwitcher
            menu={{ ...accounts, add: undefined }}
            align="center"
            trigger={
              <Button variant="ghost" className="self-center">
                <AccountAvatar n={number} />
                Account {number}
                <ChevronsUpDown data-icon="inline-end" />
              </Button>
            }
          />
        }
      />
    )

  if (state === "unlocked")
    return <Balance driver={driver} accounts={accounts} />
  return (
    <main className="min-h-svh bg-lattice px-4 py-6 text-foreground">
      <div className="mx-auto flex max-w-lg flex-col gap-5">
        <header className="flex items-center justify-between">
          <Wordmark className="text-xl" />
          <div className="flex items-center gap-2">
            <Badge variant="outline">{network.label} · test assets</Badge>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Open transaction inspector"
              title="Transaction inspector"
              nativeButton={false}
              render={<a href={inspector()} {...inspectorTarget} />}
            >
              <Binary />
            </Button>
          </div>
        </header>
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">
              {driver.archive ? "Daisugi archive" : "Create your Qrypt wallet"}
            </CardTitle>
            <CardDescription>
              {driver.archive
                ? "Daisugi is retired. Restore a local backup for export only. Its onchain key status cannot be confirmed."
                : "A post-quantum wallet for test payments. New wallets start with test USDC, and the network fee can be paid in it, so you need no ETH."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {creating === "phrase" ? (
              <PhraseSetup
                onConfirmed={(confirmed) => {
                  setPhrase(confirmed)
                  setCreating("protect")
                }}
                onCancel={() => setCreating(undefined)}
              />
            ) : creating === "protect" ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Words confirmed. How should this device unlock your wallet?
                </p>
                <ProtectionChoice
                  action="Create"
                  onChosen={async (p) => {
                    await driver.create(phrase, p)
                  }}
                />
              </>
            ) : (
              <>
                <Alert>
                  <ShieldCheck />
                  <AlertTitle>Experimental, {network.label} only</AlertTitle>
                  <AlertDescription>
                    {driver.archive
                      ? "Restore a local backup for export only."
                      : "You get 24 recovery words. They are the only way back into your wallet, so you write them down and prove it before the wallet opens. Your password or passkey only unlocks this device."}
                  </AlertDescription>
                </Alert>
                {!driver.archive && (
                  <Button
                    size="lg"
                    disabled={recovering}
                    onClick={() => setCreating("phrase")}
                  >
                    Create a new wallet
                  </Button>
                )}
                {!driver.archive && passkeysAllowedHere() && (
                  <Button
                    disabled={recovering}
                    variant="outline"
                    onClick={async () => {
                      setRecovering(true)
                      setFailure("")
                      try {
                        await driver.recover()
                      } catch (e) {
                        setFailure(message(e))
                      } finally {
                        setRecovering(false)
                      }
                    }}
                  >
                    {recovering && <Spinner data-icon="inline-start" />}
                    Recover with passkey
                  </Button>
                )}
                {failure && (
                  <Alert variant="destructive">
                    <TriangleAlert />
                    <AlertDescription>{failure}</AlertDescription>
                  </Alert>
                )}
                <Button
                  disabled={recovering}
                  variant="outline"
                  onClick={() =>
                    driver.archive ? setArchiveRestore(true) : setRestore(true)
                  }
                >
                  {driver.archive
                    ? "Restore from a backup"
                    : "Restore with recovery phrase"}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
        <PhraseRestoreDialog
          open={restore}
          onOpenChange={setRestore}
          onRestore={(words, protection) => driver.restore(words, protection)}
        />
        <RestoreDialog
          open={archiveRestore}
          onOpenChange={setArchiveRestore}
          needsVault
          onRestore={async (file, password, protection) => {
            if (!protection) throw Error("Choose how to unlock this device.")
            await driver.archiveBackup!.restore(file, password, protection)
          }}
        />
        {saved.length ? (
          <AccountSwitcher
            menu={accounts}
            align="center"
            trigger={
              <Button variant="ghost" className="self-center">
                Switch account
                <ChevronsUpDown data-icon="inline-end" />
              </Button>
            }
          />
        ) : (
          <p className="text-center text-sm text-muted-foreground">
            <a className="underline" href={accounts.archiveHref}>
              {driver.archive
                ? "Open Hegotá"
                : "Daisugi retired · access backups"}
            </a>
            {" · "}
            <a
              className="underline underline-offset-4 hover:text-foreground"
              href={legacy}
            >
              Falcon archive
            </a>
          </p>
        )}
      </div>
    </main>
  )
}

function sectionFromHash(): Section {
  const hash = location.hash.slice(1)
  if (hash === "swap" || hash === "rotate") return "portfolio"
  switch (hash) {
    case "send":
    case "phrase":
    case "activity":
    case "settings":
    case "hood":
      return hash
    default:
      return "portfolio"
  }
}
function Balance({
  driver,
  accounts,
}: {
  driver: WalletDriver
  accounts: AccountMenu
}) {
  const phone = useMediaQuery("(max-width: 767px)")
  const { network } = driver
  const [transfers, setTransfers] =
    useState<Awaited<ReturnType<View["transfers"]>>>()
  const [receive, setReceive] = useState(location.hash === "#receive")
  const [view, setView] = useState<View>()
  const [local, setLocal] = useState<Account>()
  const [networkError, setNetworkError] = useState("")
  const [error, setError] = useState("")
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [to, setTo] = useState("")
  const [amount, setAmount] = useState("")
  const [review, setReview] = useState<Review>()
  const [replacing, setReplacing] = useState(false)
  const [replacement, setReplacement] = useState<Replacement>()
  const [replaced, setReplaced] = useState<Replacement>()
  const [words, setWords] = useState<string>()
  const [securingError, setSecuringError] = useState("")
  const [securingRun, setSecuringRun] = useState(0)
  const [tab, setTab] = useState<Section>(sectionFromHash)
  const [currency, setCurrency] = useState("")
  const [output, setOutput] = useState<string>()
  const [sponsored, setSponsored] = useState(false)
  const [copied, setCopied] = useState(false)
  const pay = useRef(payRequest())
  const last = useRef(0)
  /** Fills the send form from a pay link or a scanned code. */
  const fill = useCallback(
    (req: PaymentRequest, holdings: View["holdings"]) => {
      setCurrency("")
      setError("")
      const symbol = (req.asset ?? (req.amount ? "USDC" : "ETH")).toLowerCase()
      if (symbol !== "eth") {
        const token = holdings.find(
          (t) =>
            t.address.toLowerCase() === symbol ||
            t.symbol.toLowerCase() === symbol
        )
        if (!token || token.balance === null) {
          setError("This payment asks for an asset this account cannot send.")
          return
        }
        setCurrency(token.address)
      }
      setTo(req.to)
      setAmount(req.amount ?? "")
    },
    []
  )
  const refresh = useCallback(async () => {
    const request = ++last.current
    try {
      const snapshot = await driver.refresh((a) => {
        if (request === last.current) setLocal(a)
      })
      if (request === last.current) {
        setView(snapshot)
        setNetworkError("")
        const link = pay.current
        if (link) {
          pay.current = null
          history.replaceState(null, "", home + location.search + "#send")
          setTab("send")
          fill(link, snapshot.holdings)
        }
      }
    } catch (e) {
      if (request === last.current) setNetworkError(message(e))
    }
  }, [driver, fill])
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (view) return
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [view])
  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0)
    const id = setInterval(() => void refresh(), 12000)
    return () => {
      clearTimeout(timer)
      clearInterval(id)
    }
  }, [refresh])
  // A restored account moves to a fresh key before anything else. The wallet does it on its own, once per visit.
  const securing = view?.securing
  const securingKey = view?.account.address
  useEffect(() => {
    if (!securing || !view) return
    let live = true
    view
      .secure()
      .catch((e) => live && setSecuringError(message(e)))
      .finally(() => live && void refresh())
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [securing, securingKey, securingRun])
  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError("")
    setNote("")
    try {
      await task()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  const change = useCallback((dest: Section) => {
    setTab(dest)
    setTo("")
    setAmount("")
    setSponsored(false)
    setOutput(undefined)
    setReview(undefined)
    setReplacing(false)
    setReplacement(undefined)
    setWords(undefined)
    setError("")
    setNote("")
    setReceive(false)
    window.scrollTo(0, 0)
  }, [])
  useEffect(() => {
    function sync() {
      if (busy) {
        history.replaceState(null, "", "#" + tab)
        return
      }
      change(sectionFromHash())
      setReceive(location.hash === "#receive")
    }
    window.addEventListener("hashchange", sync)
    return () => window.removeEventListener("hashchange", sync)
  }, [busy, change, tab])
  // An inclusion seen live gets a toast; the receipt itself lives in Activity. Loading the page or switching accounts never toasts.
  const seen = useRef<{
    address: Address
    hash?: string
    status?: Activity["status"]
  }>(undefined)
  useEffect(() => {
    if (!view) return
    const latest = view.attempt
    const before = seen.current
    seen.current = {
      address: view.account.address,
      hash: latest?.hash,
      status: latest?.status,
    }
    if (
      !before ||
      before.address !== view.account.address ||
      latest?.status !== "included"
    )
      return
    if (before.hash === latest.hash && before.status === "included") return
    toast.add({
      type: "success",
      title: kindLabel(latest.kind) + " included",
      description: latest.label + (latest.to ? " to " + short(latest.to) : ""),
      actionProps: {
        children: "Inspect",
        onClick: () =>
          window.open(inspector(latest.hash), extension ? "_blank" : "_self"),
      },
    })
  }, [view])
  function switchTo(dest: Section) {
    // A passkey prompt or a long signature can close an extension popup halfway, so these open in a tab.
    if (toolbar && (dest === "phrase" || dest === "rotate")) {
      window.open(home + location.search + "#" + dest, "_blank", "noopener")
      return
    }
    if (dest !== tab) history.pushState(null, "", "#" + dest)
    change(dest)
  }
  /** Opens a ready review in the action area. */
  function show(prepare: () => Review | Promise<Review>) {
    void run(async () => {
      const ready = await prepare()
      switchTo("send")
      setReview(ready)
    })
  }
  const lock = () => void driver.vault.lock()
  function prefill(req: PaymentRequest) {
    if (busy || !view) return
    switchTo("send")
    fill(req, view.holdings)
  }
  if (!view && !networkError)
    return (
      <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
        <div
          role="status"
          className="flex flex-col items-center gap-4 text-sm text-muted-foreground motion-safe:animate-rise"
          style={{ animationDelay: "300ms" }}
        >
          <LogoMark className="size-10 text-foreground" />
          <span className="flex items-center gap-2">
            <Spinner />
            {slow
              ? "Still connecting to " + driver.network.label + "…"
              : "Loading your wallet…"}
          </span>
          {slow && (
            <Button variant="outline" size="sm" onClick={() => void refresh()}>
              Try again
            </Button>
          )}
        </div>
      </main>
    )
  if (!view)
    return (
      <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
        <div className="flex w-full max-w-md flex-col gap-4">
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>
              {driver.archive
                ? "Daisugi archive"
                : "Could not load your wallet"}
            </AlertTitle>
            <AlertDescription className="break-words">
              {networkError}
            </AlertDescription>
          </Alert>
          {driver.archive ? (
            <a href={home} onClick={lock} className="underline">
              Open Hegotá
            </a>
          ) : (
            <Button onClick={() => void refresh()}>
              <RefreshCw data-icon="inline-start" />
              Try again
            </Button>
          )}
          {local && driver.archiveBackup && (
            <Card>
              <CardContent className="grid gap-3 text-sm">
                <p>
                  Save the key on this device. Its onchain status is
                  unconfirmed. Keep any newer backup too.
                </p>
                <Backup
                  driver={driver}
                  target={local}
                  pending={false}
                  busy={busy}
                  run={run}
                  onVerified={() => setNote("Local backup verified.")}
                />
                {error && <p role="alert">{error}</p>}
                {note && <p role="status">{note}</p>}
              </CardContent>
            </Card>
          )}
          <div className="flex items-center justify-between gap-2">
            <AccountSwitcher
              menu={accounts}
              trigger={
                <Button variant="ghost" size="sm">
                  <AccountAvatar n={accounts.current} />
                  Account {accounts.current}
                  <ChevronsUpDown data-icon="inline-end" />
                </Button>
              }
            />
            <Button variant="ghost" size="sm" onClick={lock}>
              <Lock data-icon="inline-start" />
              Lock wallet
            </Button>
          </div>
        </div>
      </main>
    )
  if (view.securing)
    return (
      <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
        <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
          <LogoMark className="size-10 text-foreground" />
          {securingError ? (
            <>
              <Alert variant="destructive">
                <TriangleAlert />
                <AlertTitle>Could not secure your wallet</AlertTitle>
                <AlertDescription className="break-words">
                  {securingError}
                </AlertDescription>
              </Alert>
              <p className="text-sm text-muted-foreground">
                An account may need a little test ETH or test USDC for the
                network fee. Send some to this address, then try again.
              </p>
              <p
                aria-label="Account address"
                className="font-mono text-xs break-all"
              >
                {view.account.address}
              </p>
              <Button
                variant="outline"
                nativeButton={false}
                render={
                  <a href={network.faucet} target="_blank" rel="noreferrer" />
                }
              >
                Open {network.label} faucet
                <ExternalLink data-icon="inline-end" />
              </Button>
              <Button
                onClick={() => {
                  setSecuringError("")
                  // Read the balances again first: the account may have been funded since the view loaded.
                  void refresh().then(() => setSecuringRun((n) => n + 1))
                }}
              >
                <RefreshCw data-icon="inline-start" />
                Try again
              </Button>
            </>
          ) : (
            <div role="status" className="flex flex-col items-center gap-3">
              <span className="flex items-center gap-2 font-medium">
                <Spinner />
                Securing your wallet…
              </span>
              <p className="text-sm text-muted-foreground">
                Your recovery phrase brought this account back. Qrypt is moving
                it to a fresh key before you can pay. It takes about a minute.
              </p>
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={lock}>
            <Lock data-icon="inline-start" />
            Lock wallet
          </Button>
        </div>
      </main>
    )
  const { account, state, attempt, holdings, legacy } = view
  const selected = holdings.find((t) => t.address === currency)
  const symbol = selected?.symbol ?? "ETH"
  const decimals = selected?.decimals ?? 18
  const swapping = tab === "swap"
  const pending = attempt?.status === "pending"
  const locked = busy || !!networkError || pending
  const active = state.active
  const usdcHolding = holdings.find((t) => t.symbol === "USDC")
  const receiving = legacy?.upgraded ?? account.address

  const outputAddress = output ?? (currency ? "" : (holdings[0]?.address ?? ""))
  async function reviewPayment() {
    if (
      !/^(?:\d+\.?\d*|\.\d+)$/.test(amount) ||
      (amount.split(".")[1]?.length ?? 0) > decimals
    )
      throw Error(
        "Enter a " +
          symbol +
          " amount with up to " +
          decimals +
          " decimal places."
      )
    const value = parseUnits(amount, decimals)
    if (value <= 0n) throw Error("Enter a positive amount.")
    if (currency && !selected) throw Error("Select an available asset.")
    if (swapping) {
      setReview(
        await view!.swap(
          value,
          selected?.address,
          outputAddress ? (outputAddress as Address) : undefined
        )
      )
      return
    }
    if (!isAddress(to.trim())) throw Error("Enter a valid Ethereum address.")
    setReview(
      view!.payment(
        getAddress(to.trim()),
        value,
        selected?.address,
        sponsored || undefined
      )
    )
  }

  const Shell = phone ? DriverMobile : DriverDashboard
  const assets = [
    { kind: "eth" as const },
    ...holdings.map((t) => ({ ...t, kind: "erc20" as const })),
  ]
  const balances = {
    eth: state.funds,
    ...Object.fromEntries(
      holdings.map((t) => [t.address.toLowerCase(), t.balance])
    ),
  }
  const copyAddress = () =>
    void run(async () => {
      await navigator.clipboard.writeText(account.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  const funding = (
    <Card>
      <CardHeader>
        <CardTitle>Start using your account</CardTitle>
        <CardDescription>
          It activates with your first payment. Network fees can be paid in test
          USDC, so you need no ETH.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <InputGroup>
          <InputGroupInput
            readOnly
            aria-label="Account address"
            value={account.address}
            className="font-mono text-xs"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton aria-label="Copy address" onClick={copyAddress}>
              {copied ? <Check /> : <Copy />}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        <Button
          variant="outline"
          nativeButton={false}
          render={<a href={network.faucet} target="_blank" rel="noreferrer" />}
        >
          Open {network.label} faucet
          <ExternalLink data-icon="inline-end" />
        </Button>
      </CardContent>
    </Card>
  )
  const upgrade = legacy && (
    <Card>
      <CardHeader>
        <CardTitle>Your account has an upgrade</CardTitle>
        <CardDescription>
          This is your earlier account. It can only send test ETH. Move the ETH
          to your upgraded account for test USDC payments, swaps, passkey
          recovery and key changes. The address changes, the key stays the same.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Upgraded account</span>
        <span className="font-mono text-xs break-all">{legacy.upgraded}</span>
      </CardContent>
      <CardFooter>
        <Button disabled={locked} onClick={() => show(() => legacy.move())}>
          <MoveRight data-icon="inline-start" />
          Move to your upgraded account
        </Button>
      </CardFooter>
    </Card>
  )
  const testTokens = !legacy && holdings.length > 0 && (
    <Card>
      <CardHeader>
        <CardTitle>Test tokens</CardTitle>
        <CardDescription>
          Mint test tokens to try payments and swaps. They have no value.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {holdings.map((t) => (
          <Button
            key={t.address}
            variant="outline"
            disabled={locked}
            onClick={() =>
              show(() => view.mint(t.address, parseUnits("100", t.decimals)))
            }
          >
            <Coins data-icon="inline-start" />
            Get 100 test {t.symbol}
          </Button>
        ))}
      </CardContent>
    </Card>
  )

  const portfolio = (
    <>
      <BalanceHero
        account={account.address}
        eth={legacy ? state.funds : undefined}
        usdc={usdcHolding?.balance}
        onReceive={() => setReceive(true)}
        onSend={() => switchTo("send")}
        onSwap={legacy ? undefined : () => switchTo("swap")}
      />
      {upgrade}
      {!active && !legacy && funding}
      <Card>
        <CardHeader>
          <CardTitle>Assets</CardTitle>
        </CardHeader>
        <CardContent>
          <AssetList assets={assets} holdings={balances} />
        </CardContent>
      </Card>
      {testTokens}
    </>
  )
  const status = (
    <>
      <p className="text-xs text-muted-foreground">
        Experimental · {network.label} · Test assets only
      </p>
      {networkError && (
        <p role="alert" className="text-sm break-words text-destructive">
          {networkError}
        </p>
      )}
      {attempt && attempt.status !== "included" && (
        <Card>
          <CardContent className="grid gap-1 text-sm">
            <a
              className="flex items-center gap-1 underline"
              target="_blank"
              rel="noreferrer"
              href={inspector(attempt.hash)}
            >
              {kindLabel(attempt.kind)} · {attempt.status} ·{" "}
              {short(attempt.hash)}
              <ExternalLink className="size-3" />
            </a>
            <span>
              {attempt.label}
              {attempt.to ? " to " + short(attempt.to) : ""}
            </span>
            {attempt.fee && <span>Fee {shortFee(attempt.fee)}</span>}
            <a
              className="flex items-center gap-1 text-muted-foreground underline"
              href={inspector(attempt.hash)}
              {...inspectorTarget}
            >
              <Binary className="size-3" />
              Inspect frames, payer and fees
            </a>
            {attempt.status === "unconfirmed" && (
              <p>Not confirmed yet. Check the explorer before trying again.</p>
            )}
            {pending && <p>Waiting for the network. Do not send it again.</p>}
            {attempt.status === "failed" && (
              <p>
                It did not go through. The network fee may still have been
                charged, so check your balance first.
              </p>
            )}
          </CardContent>
        </Card>
      )}
      {error && (
        <p role="alert" className="break-all text-destructive">
          {error}
        </p>
      )}
      {note && <p role="status">{note}</p>}
    </>
  )
  const activity = (
    <div className="grid gap-4">
      {view.history.length ? (
        <section className="rounded-xl border p-4 text-sm">
          <h3 className="font-medium">On this device</h3>
          {view.history.map((item) => (
            <a
              key={item.hash}
              target="_blank"
              rel="noreferrer"
              href={inspector(item.hash)}
              className="mt-3 block border-t pt-3"
            >
              {kindLabel(item.kind)} · {item.label}{" "}
              {item.to && "→ " + short(item.to)} · {item.status}
              <div className="text-xs text-muted-foreground">
                {short(item.hash)} {item.block && "· Block " + item.block}{" "}
                {item.fee && "· Fee " + shortFee(item.fee)}
              </div>
            </a>
          ))}
        </section>
      ) : (
        <p>No payments on this device yet.</p>
      )}
      <details className="rounded-xl border p-4 text-sm">
        <summary className="cursor-pointer">Onchain activity</summary>
        <p className="my-2 text-xs text-muted-foreground">
          Up to 50 test ETH, USDC and tEUR transfers in the last 10,000 blocks,
          including fees repaid in USDC.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !!networkError}
          onClick={() =>
            void run(async () => setTransfers(await view.transfers()))
          }
        >
          Load transfers
        </Button>
        {transfers?.length === 0 && <p>No recent transfers.</p>}
        {transfers?.map((item) => (
          <a
            key={item.id}
            href={inspector(item.hash)}
            className="mt-3 block border-t pt-3"
            target="_blank"
            rel="noreferrer"
          >
            {item.outgoing ? "Sent" : "Received"} {item.label}{" "}
            {item.outgoing ? "to" : "from"} {short(item.other)}
            <div className="text-xs text-muted-foreground">
              Block {item.block} · {short(item.hash)}
            </div>
          </a>
        ))}
      </details>
    </div>
  )

  const assetChoice = (
    id: string,
    value: string,
    pick: (value: string) => void
  ) => (
    <ToggleGroup
      id={id}
      aria-labelledby={id + "-label"}
      variant="outline"
      disabled={busy}
      value={[value || "eth"]}
      onValueChange={(v) =>
        v[0] !== undefined && pick(v[0] === "eth" ? "" : String(v[0]))
      }
    >
      <ToggleGroupItem value="eth">ETH</ToggleGroupItem>
      {holdings.map((t) => (
        <ToggleGroupItem
          key={t.address}
          value={t.address}
          disabled={t.balance === null}
        >
          {t.symbol}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
  const reviewed = review && <ReviewCard review={review} />
  const actions = (
    <div className="mx-auto grid w-full max-w-xl gap-4">
      <Card>
        <CardContent className="flex flex-col gap-4">
          {review ? (
            <>
              {reviewed}
              <Button
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    try {
                      await review.approve()
                      setAmount("")
                      setTo("")
                      const kind = review.intent.kind
                      if (replacement && review === replacement.review)
                        setReplaced(replacement)
                      switchTo(
                        kind === "swap"
                          ? "swap"
                          : kind === "send"
                            ? "send"
                            : kind === "sweep"
                              ? "phrase"
                              : "portfolio"
                      )
                    } finally {
                      setReview(undefined)
                      await refresh()
                    }
                  })
                }
              >
                {busy ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <ShieldCheck data-icon="inline-start" />
                )}
                Sign and send
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => setReview(undefined)}
              >
                Back
              </Button>
            </>
          ) : tab === "send" || swapping ? (
            <FieldGroup>
              <Field>
                <FieldTitle id="asset-label">
                  {swapping ? "Pay with" : "Asset"}
                </FieldTitle>
                {assetChoice("asset", currency, (value) => {
                  if (swapping && value === outputAddress) setOutput(currency)
                  setCurrency(value)
                  setAmount("")
                })}
              </Field>
              {swapping ? (
                <Field>
                  <FieldTitle id="receive-asset-label">Receive</FieldTitle>
                  {assetChoice("receive-asset", outputAddress, setOutput)}
                </Field>
              ) : (
                <Field>
                  <FieldLabel htmlFor="send-to">Recipient</FieldLabel>
                  <Input
                    id="send-to"
                    placeholder="0x…"
                    autoComplete="off"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="send-amount">Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="send-amount"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.trim())}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>test {symbol}</InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
              {!swapping && !legacy && usdcHolding && (
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor="fee-in-usdc">
                      Pay the network fee in test USDC
                    </FieldLabel>
                    <FieldDescription>
                      Qrypt pays the gas and you repay it in test USDC.
                      Automatic when you have no test ETH.
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="fee-in-usdc"
                    checked={sponsored}
                    disabled={busy}
                    onCheckedChange={setSponsored}
                  />
                </Field>
              )}
              <Button
                disabled={locked || !amount || (!swapping && !to)}
                onClick={() => void run(reviewPayment)}
              >
                <ArrowUpRight data-icon="inline-start" />
                {swapping ? "Get swap quote" : "Review payment"}
              </Button>
            </FieldGroup>
          ) : tab === "rotate" ? (
            <>
              <h2 className="text-lg font-semibold">Rotate key</h2>
              <p>
                {active
                  ? "Your address and recovery phrase stay the same. Qrypt moves the account to the next key from your phrase, and the old key stops working once the change lands. No new backup is needed."
                  : "Send your first payment before rotating the key."}
              </p>
              <Button
                disabled={locked || !active || !!legacy}
                onClick={() =>
                  void run(async () => setReview(await view.rotate()))
                }
              >
                <KeyRound data-icon="inline-start" />
                Rotate to the next key
              </Button>
            </>
          ) : replacing ? (
            <PhraseSetup
              confirmLabel="Review the move"
              onCancel={() => setReplacing(false)}
              onConfirmed={(phrase) =>
                void run(async () => {
                  const next = await view.replace(phrase)
                  setReplacing(false)
                  setReplacement(next)
                  setReview(next.review)
                })
              }
            />
          ) : (
            <>
              <h2 className="text-lg font-semibold">Recovery phrase</h2>
              <p className="text-muted-foreground">
                Your 24 words are the root of every key in this wallet. Keep
                them on paper. They restore your accounts anywhere, and Qrypt
                never sees them.
              </p>
              {words ? (
                <>
                  <PhraseWords phrase={words} />
                  <Button variant="outline" onClick={() => setWords(undefined)}>
                    Hide the words
                  </Button>
                </>
              ) : (
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() =>
                    void run(async () => setWords(await view.phrase()))
                  }
                >
                  <Eye data-icon="inline-start" />
                  Show my recovery phrase
                </Button>
              )}
              {replaced && (
                <Alert>
                  <ShieldCheck />
                  <AlertTitle>New phrase saved as Account {replaced.slot}</AlertTitle>
                  <AlertDescription>
                    Your assets are moving there. Open it once the change is
                    included.
                    <a
                      className="mt-2 block underline"
                      href={accounts.accountHref(replaced.slot)}
                      onClick={accounts.leave}
                    >
                      Open Account {replaced.slot}
                    </a>
                  </AlertDescription>
                </Alert>
              )}
              {!legacy && (
                <Button
                  variant="outline"
                  disabled={locked || !active}
                  onClick={() => setReplacing(true)}
                >
                  Replace recovery phrase
                </Button>
              )}
              {!legacy && !active && (
                <p className="text-xs text-muted-foreground">
                  Send your first payment before replacing the phrase.
                </p>
              )}
              {!legacy && passkeysAllowedHere() && (
                <>
                  <p className="text-xs text-muted-foreground">
                    Passkey recovery stores your phrase, encrypted so only your
                    passkey can open it, with Qrypt. It restores every account
                    saved under the passkey on a new device. Your 24 words stay
                    your main backup.
                  </p>
                  <Button
                    variant="outline"
                    disabled={locked}
                    onClick={() =>
                      void run(async () => {
                        await view.saveRecovery()
                        setNote("Passkey recovery saved.")
                      })
                    }
                  >
                    Save passkey recovery
                  </Button>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  )
  const details = (
    <div className="grid min-w-0 gap-4 text-sm">
      <h2 className="text-lg font-semibold">{driver.signature}</h2>
      <p>
        {network.label} · Chain {String(network.chainId)} · Block {state.block}
      </p>
      <a
        target="_blank"
        rel="noreferrer"
        className="font-mono break-all underline"
        href={network.explorer + "/address/" + account.address}
        title="Open network explorer"
      >
        {account.address}
      </a>
      <p>
        {legacy
          ? "Earlier account"
          : active
            ? "Account deployed"
            : "Deploys on first payment"}{" "}
        · {formatEther(state.funds)} test ETH
      </p>
      <a
        className="underline"
        href={inspector(attempt?.hash)}
        {...inspectorTarget}
      >
        Open transaction inspector
      </a>
      <Button
        variant="outline"
        disabled={locked}
        onClick={() =>
          void run(async () => {
            await view.checkProof()
            setNote(
              "Your signing key controls this account on " + network.label + "."
            )
          })
        }
      >
        <ShieldCheck data-icon="inline-start" />
        Check signing key
      </Button>
    </div>
  )
  const settings = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Wallet protection</CardTitle>
          <CardDescription>
            Your 24-word recovery phrase restores this wallet anywhere. Rotating
            the key keeps your address and phrase.
          </CardDescription>
        </CardHeader>
        {!phone && (
          <CardContent className="flex flex-col gap-3">
            <Button variant="outline" onClick={() => switchTo("phrase")}>
              Recovery phrase
            </Button>
            {!legacy && (
              <Button variant="outline" onClick={() => switchTo("rotate")}>
                Rotate key
              </Button>
            )}
          </CardContent>
        )}
      </Card>
      {!legacy && !extension && (
        <NotificationsCard
          account={account.address}
          authorize={view.authorize}
        />
      )}
    </>
  )
  return (
    <>
      <Shell
        driver={driver}
        view={view}
        section={tab}
        go={(dest) => {
          if (!busy && dest !== tab) switchTo(dest)
        }}
        lock={lock}
        refresh={() => void refresh()}
        busy={busy}
        accounts={accounts}
        portfolio={portfolio}
        actions={actions}
        status={status}
        settings={settings}
        activity={activity}
        inspector={details}
        receive={() => setReceive(true)}
        prefill={prefill}
      />
      <Toaster />
      <ReceiveDialog
        open={receive}
        onOpenChange={(open) => {
          setReceive(open)
          if (!open && location.hash === "#receive")
            history.replaceState(null, "", "#portfolio")
        }}
        account={receiving}
        chainId={Number(network.chainId)}
        network={network.label}
        assets={legacy ? [assets[0]] : [...assets.slice(1), assets[0]]}
        payLinks={!legacy}
      />
    </>
  )
}
const ticker = (value: bigint, asset?: { symbol: string; decimals: number }) =>
  formatUnits(value, asset?.decimals ?? 18) +
  " test " +
  (asset?.symbol ?? "ETH")
/** What the user is about to sign, and who pays the network fee. */
function ReviewCard({ review }: { review: Review }) {
  const { intent } = review
  const title = {
    send: "Review payment",
    swap: "Review swap",
    rotate: "Review key change",
    mint: "Review test tokens",
    sign: "Review app signature",
    sweep: "Review recovery phrase change",
    move: "Move to your upgraded account",
  }[intent.kind]
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {intent.kind === "send" || intent.kind === "move" ? (
        <>
          <strong>
            {ticker(
              intent.value,
              intent.kind === "send" ? intent.token : undefined
            )}
          </strong>
          {intent.kind === "send" && intent.token && (
            <p className="text-xs break-all text-muted-foreground">
              Token contract {intent.token.address}
            </p>
          )}
          <p className="font-mono text-xs break-all">{intent.to}</p>
          {intent.kind === "move" && (
            <p>
              Everything except the network fee moves. Tiny leftovers from
              refunds stay behind.
            </p>
          )}
        </>
      ) : intent.kind === "swap" ? (
        <>
          <strong>
            {ticker(intent.value, intent.input)} for about{" "}
            {ticker(intent.expected, intent.output)}
          </strong>
          <p>
            You get at least {ticker(intent.minimum, intent.output)}, with 0.5%
            slippage allowed.
          </p>
          <p className="text-xs text-muted-foreground">
            Uniswap v4, quote valid until{" "}
            {new Date(Number(intent.deadline) * 1000).toLocaleTimeString()}.{" "}
            {intent.input &&
              "The token approval and the swap succeed or fail together."}
          </p>
        </>
      ) : intent.kind === "mint" ? (
        <strong>{ticker(intent.value, intent.token)} to this account</strong>
      ) : intent.kind === "sweep" ? (
        <>
          <strong>Everything moves to your new recovery phrase</strong>
          <ul className="flex flex-col gap-1">
            {intent.tokens.map((t) => (
              <li key={t.token.address}>{ticker(t.value, t.token)}</li>
            ))}
            {intent.eth > 0n && <li>{ticker(intent.eth)}</li>}
          </ul>
          <p className="font-mono text-xs break-all">{intent.to}</p>
          <p className="text-xs text-muted-foreground">
            This account keeps working from your old recovery phrase. Keep the
            old words until you have checked that the new account has
            everything.
          </p>
          {intent.left.length > 0 && (
            <Alert>
              <TriangleAlert />
              <AlertTitle>These tokens stay in this account</AlertTitle>
              <AlertDescription>
                <ul className="flex flex-col gap-1">
                  {intent.left.map((t) => (
                    <li key={t.address} className="break-all">
                      {formatUnits(t.balance, t.decimals)} {t.symbol}{" "}
                      <span className="font-mono text-xs">{t.address}</span>
                    </li>
                  ))}
                </ul>
                Qrypt does not move tokens it does not list. Send them yourself
                from this account, which opens with your old recovery phrase,
                for example from a dapp connected to Qrypt.
              </AlertDescription>
            </Alert>
          )}
        </>
      ) : intent.kind === "sign" ? (
        <>
          <p>
            An app asked this account to sign a message. Approving it lets the
            app verify the signature onchain.
          </p>
          <p className="font-mono text-xs break-all">{intent.digest}</p>
        </>
      ) : (
        <p>
          This moves the account to the next key from your recovery phrase and
          keeps your address. The current key stops working once the change
          lands.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {review.activates ? "Includes account activation. " : ""}
        {review.sponsorFee !== undefined
          ? "Network fee " +
            formatUnits(review.sponsorFee, 6) +
            " test USDC, repaid to Qrypt's gas sponsor. It is charged even if the rest fails."
          : "Maximum network fee " +
            formatEther(review.maximumFee) +
            " test ETH."}
      </p>
    </div>
  )
}
function Backup({
  driver,
  target,
  pending,
  busy,
  run,
  onVerified,
}: {
  driver: WalletDriver
  target: Account
  pending: boolean
  busy: boolean
  run: (task: () => Promise<void>) => Promise<void>
  onVerified: () => void
}) {
  const [password, setPassword] = useState("")
  const [file, setFile] = useState<File>()
  return (
    <>
      <h2 className="text-lg font-semibold">
        {pending ? "Back up your next key" : "Encrypted backup"}
      </h2>
      <p className="text-muted-foreground">
        Use a separate password of at least 10 characters. Download the file and
        reopen it here to confirm it restores the right key. Use only one
        signing device.
      </p>
      <label className="grid gap-2">
        Backup password
        <Input
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <Button
        disabled={busy || password.length < 10}
        variant="outline"
        onClick={() => void run(() => driver.archiveBackup!.backup(password, pending))}
      >
        <Download />
        Download backup
      </Button>
      <label className="grid gap-2">
        Reopen backup file
        <Input
          type="file"
          accept=".json"
          onChange={(e) => setFile(e.target.files?.[0])}
        />
      </label>
      <Button
        disabled={busy || !file || password.length < 10}
        onClick={() =>
          void run(async () => {
            await driver.archiveBackup!.verify(file!, password, target)
            setPassword("")
            setFile(undefined)
            onVerified()
          })
        }
      >
        Verify backup
      </Button>
    </>
  )
}
