import { DriverDashboard } from "@/components/dashboard/driver-dashboard"
import { DriverMobile } from "@/components/mobile/driver-mobile"
import { AssetList } from "@/components/wallet/asset-list"
import { BalanceHero } from "@/components/wallet/balance-hero"
import { useMediaQuery } from "@/hooks/use-media-query"
import type { AccountMenu, RecoveryAction, Section } from "@/lib/wallet/shell"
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
  Fingerprint,
  KeyRound,
  Lock,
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { NotificationsCard } from "@/components/wallet/notifications-card"
import { Spinner } from "@/components/ui/spinner"
import { toast, Toaster } from "@/components/ui/toast"
import { ProtectionChoice } from "@/components/vault/protection-choice"
import { PhraseSetup, PhraseWords } from "@/components/wallet/phrase-setup"
import { RecoveryDialogs } from "@/components/wallet/recovery-dialogs"
import { UnlockForm } from "@/components/vault/unlock-form"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useKeepAlive, useVaultState } from "@/components/vault/use-vault"
import { ReceiveDialog } from "@/components/wallet/receive-dialog"
import { RestoreDialog } from "@/components/wallet/restore-dialog"
import { passkeysAllowedHere } from "@/lib/passkey"
import { renewPush, silencePush } from "@/lib/push"
import { openWallet } from "@/lib/wallet/registry"
import {
  AccountMoved,
  FeeChanged,
  type Account,
  type Activity,
  type Replacement,
  type View,
  type Review,
  type WalletDriver,
} from "@/lib/wallet/driver"
import { BLOCK_MS, untilNext, type LastRead } from "@/lib/wallet/poll"
import { attemptOf, feeLine, wantsFunds } from "@/lib/hegota/payment"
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
    rotate: "Rotate key",
    sweep: "Replace recovery phrase",
    swap: "Swap",
    mint: "Test tokens",
    sign: "App signature",
    send: "Payment",
  })[kind]
const statusLabel = (a: Activity) =>
  a.status === "delayed" && !a.seen ? "not sent yet" : a.status
/**
 * The wallet reads the chain once a block while someone uses it, once a minute when it only lies open, and not at all in a
 * hidden tab. Every read is a request to the site's host, whose free plan has a million a month.
 */
const IDLE_AFTER_MS = 2 * 60_000
const IDLE_EVERY_MS = 55_000
/** A pay link (/pay?to=…) opens the wallet with the payment filled in. */
const payRequest = () =>
  location.pathname.replace(/\/+$/, "") === "/pay"
    ? parsePaymentRequest(location.href)
    : null
/** #restore and #recover open that dialog, for links from the toolbar popup and the approval window. */
const recoveryFromHash = (): RecoveryAction | undefined =>
  location.hash === "#restore"
    ? "phrase"
    : location.hash === "#recover"
      ? "passkey"
      : undefined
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
  const [recovery, setRecovery] = useState(
    driver.archive ? undefined : recoveryFromHash
  )
  /** Opens an account's page, in a tab from the toolbar popup. */
  const visit = (slot: number, hash = "") => {
    const target = base + "account=" + slot + hash
    if (toolbar)
      void chrome.tabs
        .create({ url: chrome.runtime.getURL(target) })
        .then(() => window.close())
    else location.href = target
  }
  const accounts: AccountMenu = {
    current: number,
    saved,
    accountHref: (n) => base + "account=" + n,
    add:
      saved.includes(number) && driver.addAccount
        ? async () => visit(await driver.addAccount!())
        : undefined,
    recovery: driver.archive
      ? undefined
      : {
          passkey: passkeysAllowedHere(),
          remove: saved.includes(number),
          // The popup closes on a Face ID prompt or a click elsewhere, so a restore runs in a tab.
          open: (action) =>
            toolbar && action !== "remove"
              ? visit(number, action === "phrase" ? "#restore" : "#recover")
              : setRecovery(action),
        },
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
  const [archiveRestore, setArchiveRestore] = useState(false)
  const [creating, setCreating] = useState<"phrase" | "protect">()
  // Between the words and the password. Not state: React keeps the last value of a state for a while after it changes.
  const phrase = useRef("")
  if (!state) return null
  const dialogs = !driver.archive && (
    <RecoveryDialogs
      driver={driver}
      action={recovery}
      close={() => {
        setRecovery(undefined)
        if (recoveryFromHash())
          history.replaceState(null, "", location.pathname + location.search)
      }}
      onRestored={(slot) => {
        // A first wallet opens in place. Anything else reloads, so no view of the replaced account is left.
        if (slot !== number || saved.includes(number)) visit(slot)
      }}
      onRemoved={(gone) => {
        void silencePush(gone)
          .catch(() => undefined)
          .finally(() => (location.href = toolbar ? "popup.html" : home))
      }}
    />
  )
  if (state === "locked")
    return (
      <>
        <UnlockScreen
          vault={vault}
          alternative={
            <>
              {accounts.recovery && (
                <div className="flex flex-col gap-1">
                  <p className="pt-3 text-sm text-muted-foreground">
                    Forgot how to unlock it?
                  </p>
                  <RecoveryButtons recovery={accounts.recovery} variant="ghost" />
                </div>
              )}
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
            </>
          }
        />
        {dialogs}
      </>
    )

  if (state === "unlocked")
    return (
      <>
        <Balance driver={driver} accounts={accounts} />
        {dialogs}
      </>
    )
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
                  phrase.current = confirmed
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
                    await driver.create(phrase.current, p)
                    phrase.current = ""
                    setCreating(undefined)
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
                    driver.archive
                      ? setArchiveRestore(true)
                      : setRecovery("phrase")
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
        {dialogs}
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

/** Restore with the phrase or the passkey, as buttons for the screens where nothing else works. */
function RecoveryButtons({
  recovery,
  variant,
}: {
  recovery: NonNullable<AccountMenu["recovery"]>
  variant: "outline" | "ghost"
}) {
  return (
    <>
      <Button variant={variant} onClick={() => recovery.open("phrase")}>
        <KeyRound data-icon="inline-start" />
        Restore with recovery phrase
      </Button>
      {recovery.passkey && (
        <Button variant={variant} onClick={() => recovery.open("passkey")}>
          <Fingerprint data-icon="inline-start" />
          Recover with passkey
        </Button>
      )}
    </>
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
  /** Another device holds this account's key now, so nothing here works until it is restored. */
  const [moved, setMoved] = useState(false)
  const [told, setError] = useState("")
  /** The transaction that error is about, if it left one behind that could still land. */
  const [doubt, setDoubt] = useState<string>()
  const decided = [view?.attempt, view?.attempt?.instead].some(
    (a) =>
      a?.hash === doubt &&
      ["included", "failed", "unconfirmed", "dropped"].includes(a?.status ?? "")
  )
  const error = decided ? "" : told
  const [note, setNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [to, setTo] = useState("")
  const [amount, setAmount] = useState("")
  const [review, setReview] = useState<Review>()
  const [replacing, setReplacing] = useState(false)
  const [replacement, setReplacement] = useState<Replacement>()
  /** The new phrase's slot. The replacement itself holds the phrase, so it is not kept. */
  const [replaced, setReplaced] = useState<number>()
  const [words, setWords] = useState<string>()
  const [revealing, setRevealing] = useState(false)
  const [securingError, setSecuringError] = useState<Error>()
  const [securingRun, setSecuringRun] = useState(0)
  const [tab, setTab] = useState<Section>(sectionFromHash)
  const [currency, setCurrency] = useState("")
  const [output, setOutput] = useState<string>()
  const [copied, setCopied] = useState(false)
  const pay = useRef(payRequest())
  const last = useRef(0)
  const chain = useRef<LastRead>({ asked: 0, misses: 0, pending: false })
  /** Whether something is on its way, so that the next block matters even to a user who only watches. */
  const moving = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  /** Sets the timer for the next read of the chain, while this screen is open. */
  const plan = useRef(() => {})
  /** Fills the send form from a pay link or a scanned code. */
  const fill = useCallback(
    (req: PaymentRequest, holdings: View["holdings"]) => {
      setCurrency("")
      setError("")
      setDoubt(undefined)
      setNote("")
      if (req.link && req.chain !== undefined && req.chain !== network.chainId) {
        setError("This payment link is for another network. Ask for a new one.")
        return
      }
      if (req.link && req.chain === undefined)
        setNote("This payment link does not say which network it is for, so it may be an old one. Ask whoever sent it before you pay.")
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
    [network.chainId]
  )
  const refresh = useCallback(async () => {
    const request = ++last.current
    // The timer never starts a second read beside this one, however long it takes.
    clearTimeout(timer.current)
    const read = chain.current
    read.asked = Date.now()
    try {
      const snapshot = await driver.refresh((a) => {
        if (request === last.current) setLocal(a)
      })
      if (request === last.current) {
        const { setup, state } = snapshot
        const status = snapshot.attempt?.status
        read.misses = read.block !== undefined && state.time - read.block < BLOCK_MS / 2 ? read.misses + 1 : 0
        read.block = state.time
        read.pending = status === "pending"
        // An account that does not exist yet waits for its user. One that setup refused waits for nothing either.
        moving.current = (!!setup && !setup.error) || snapshot.securing || read.pending || status === "delayed"
        setView(snapshot)
        setNetworkError("")
        setMoved(false)
        const link = pay.current
        if (link) {
          pay.current = null
          history.replaceState(null, "", home + location.search + "#send")
          setTab("send")
          fill(link, snapshot.holdings)
        }
      }
    } catch (e) {
      if (request !== last.current) return
      read.misses++
      setNetworkError(message(e))
      setMoved(e instanceof AccountMoved)
    } finally {
      if (request === last.current) plan.current()
    }
  }, [driver, fill])
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (view) return
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [view])
  useEffect(() => {
    let used = Date.now()
    const wake = (read: LastRead) => {
      timer.current = setTimeout(() => {
        const now = Date.now()
        const idle = !moving.current && now - used > IDLE_AFTER_MS
        // A turn without a read counts from now, or the block it let pass would be due at once.
        if (document.hidden || (idle && now - chain.current.asked <= IDLE_EVERY_MS)) wake({ ...chain.current, asked: now })
        else void refresh()
      }, untilNext(read, Date.now()))
    }
    plan.current = () => wake(chain.current)
    const touch = () => {
      used = Date.now()
    }
    const back = () => {
      if (document.hidden) return
      touch()
      void refresh()
    }
    const online = () => {
      if (!document.hidden) void refresh()
    }
    timer.current = setTimeout(() => void refresh(), 0)
    window.addEventListener("online", online)
    document.addEventListener("visibilitychange", back)
    window.addEventListener("pointerdown", touch)
    window.addEventListener("keydown", touch)
    return () => {
      plan.current = () => {}
      clearTimeout(timer.current)
      window.removeEventListener("online", online)
      document.removeEventListener("visibilitychange", back)
      window.removeEventListener("pointerdown", touch)
      window.removeEventListener("keydown", touch)
    }
  }, [refresh])
  // A restored account moves to a fresh key before anything else. The wallet does it on its own, once per visit.
  const securing = view?.securing
  const securingKey = view?.account.address
  // Notifications of this account that ended with those of a removed one start again.
  const settledIn = !!view?.state.active && !securing
  useEffect(() => {
    if (settledIn && view && !extension)
      void renewPush(view.account.address, view.authorize).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settledIn, securingKey])
  useEffect(() => {
    if (!securing || !view) return
    let live = true
    view
      .secure()
      .catch((e) => live && setSecuringError(e))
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
      setDoubt(attemptOf(e))
    } finally {
      setBusy(false)
    }
  }

  const change = useCallback((dest: Section) => {
    setTab(dest)
    setTo("")
    setAmount("")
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
    const latest = view.attempt?.instead ?? view.attempt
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
  /** Where the user goes. A review that is on the way must not land on another screen. */
  function go(dest: Section) {
    if (!busy && dest !== tab) switchTo(dest)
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
  const foot = (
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
  )
  if (!view || moved)
    return (
      <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
        <div className="flex w-full max-w-md flex-col gap-4">
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>
              {driver.archive
                ? "Daisugi archive"
                : moved
                  ? "This account moved to another device"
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
          ) : moved ? (
            <Button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await driver.reclaim!()
                  setSecuringError(undefined)
                  await refresh()
                  setSecuringRun((n) => n + 1)
                })
              }
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <KeyRound data-icon="inline-start" />
              )}
              Use it on this device again
            </Button>
          ) : (
            <Button onClick={() => void refresh()}>
              <RefreshCw data-icon="inline-start" />
              Try again
            </Button>
          )}
          {accounts.recovery && (
            <RecoveryButtons recovery={accounts.recovery} variant="outline" />
          )}
          {!driver.archive && error && <p role="alert">{error}</p>}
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
          {foot}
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
                  {message(securingError)}
                </AlertDescription>
              </Alert>
              {wantsFunds(securingError) && (
                <>
                  <p className="text-sm text-muted-foreground">
                    A little test ETH at this address pays the network fee.
                  </p>
                  <p
                    aria-label="Account address"
                    className="font-mono text-xs break-all"
                  >
                    {view.account.address}
                  </p>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await view.testEth()
                        setNote("0.01 test ETH is on its way. Try again in half a minute.")
                      })
                    }
                  >
                    <Coins data-icon="inline-start" />
                    Get test ETH
                  </Button>
                  {error && <p role="alert" className="text-sm break-words text-destructive">{error}</p>}
                  {note && <p role="status" className="text-sm">{note}</p>}
                </>
              )}
              <Button
                onClick={() => {
                  if (securingError instanceof FeeChanged) securingError.accept()
                  setSecuringError(undefined)
                  // Read the balances again first: the account may have been funded since the view loaded.
                  void refresh().then(() => setSecuringRun((n) => n + 1))
                }}
              >
                <RefreshCw data-icon="inline-start" />
                {securingError instanceof FeeChanged ? "Accept this fee" : "Try again"}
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
          {foot}
        </div>
      </main>
    )
  const { account, state, attempt, holdings, setup } = view
  const selected = holdings.find((t) => t.address === currency)
  const symbol = selected?.symbol ?? "ETH"
  const decimals = selected?.decimals ?? 18
  const swapping = tab === "swap"
  const pending = attempt?.status === "pending"
  /** A phrase replacement that needs the user to go on. */
  const stopped = !!view.move && !view.move.sent
  const locked = busy || !!networkError || pending
  const active = state.active
  const usdcHolding = holdings.find((t) => t.symbol === "USDC")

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
      await view!.payment(getAddress(to.trim()), value, selected?.address)
    )
  }

  /** A toast either way, since the button sits outside the screens that show errors. */
  const testEth = () =>
    void run(async () => {
      try {
        await view.testEth()
        toast.add({
          type: "success",
          title: "Test ETH is on its way",
          description: "0.01 test ETH arrives in about half a minute.",
        })
      } catch (e) {
        toast.add({ type: "error", title: "No test ETH this time", description: message(e) })
      }
    })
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
  const settingUp = setup && (
    <Card>
      <CardHeader>
        <CardTitle>Setting up your account</CardTitle>
        <CardDescription>
          Qrypt gives your account 100 test USDC on {network.label},
          so the network fee can be paid in it and you need no ETH. It takes
          about a minute.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {setup.error ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>Setup did not finish</AlertTitle>
            <AlertDescription className="break-words">
              {setup.error}
            </AlertDescription>
          </Alert>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Spinner />
            Getting your test USDC…
          </p>
        )}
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
      </CardContent>
      {setup.error && (
        <CardFooter>
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await setup.retry()
                await refresh()
              })
            }
          >
            <RefreshCw data-icon="inline-start" />
            Try again
          </Button>
        </CardFooter>
      )}
    </Card>
  )
  const restoring = view.restore && (
    <Card>
      <CardHeader>
        <CardTitle>Finish restoring this wallet</CardTitle>
        <CardDescription>
          Another device may still have this account's key. Before you pay from
          here, Qrypt creates the account on the network and moves it to a fresh
          key.
          {" " +
            (view.restore.problem ?? "The move costs this. " + view.restore.fee)}{" "}
          Want more test ETH? Use the {network.label} faucet first, since it
          refuses the address afterwards.
        </CardDescription>
      </CardHeader>
      <CardFooter>
        <Button
          disabled={locked || view.restore.problem !== undefined}
          onClick={() =>
            void run(async () => {
              if (view.restore?.problem === undefined)
                await view.restore?.finish()
              await refresh()
            })
          }
        >
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <KeyRound data-icon="inline-start" />
          )}
          Finish restoring
        </Button>
      </CardFooter>
    </Card>
  )
  const testTokens = holdings.length > 0 && (
    <Card>
      <CardHeader>
        <CardTitle>Test tokens</CardTitle>
        <CardDescription>
          Get test ETH and tokens to try payments and swaps. They have no value.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={locked} onClick={testEth}>
          <Coins data-icon="inline-start" />
          Get test ETH
        </Button>
        {holdings.map((t) => (
          <Button
            key={t.address}
            variant="outline"
            disabled={locked || !!view.restore}
            onClick={() =>
              show(() => view.mint(t.address, parseUnits("100", t.decimals)))
            }
          >
            <Coins data-icon="inline-start" />
            Get 100 test {t.symbol}
          </Button>
        ))}
      </CardContent>
      {!state.deployed && (
        <CardFooter>
          <p className="text-sm text-muted-foreground">
            Need more test ETH? Paste your address into the{" "}
            <a
              className="font-medium text-foreground underline underline-offset-4"
              href={network.faucet}
              target="_blank"
              rel="noreferrer"
            >
              {network.label} faucet
            </a>{" "}
            before your first payment. After it, that faucet no longer accepts
            the address.
          </p>
        </CardFooter>
      )}
    </Card>
  )

  const portfolio = (
    <>
      <BalanceHero
        account={account.address}
        usdc={usdcHolding?.balance}
        onReceive={() => setReceive(true)}
        onSend={() => go("send")}
        onSwap={() => go("swap")}
      />
      {settingUp}
      {restoring}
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
      {view.outdated && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>Qrypt has moved to a new network</AlertTitle>
          <AlertDescription>
            {extension
              ? "This extension is for the old one. Remove it, and install the current extension from qrypt.money. Your 24 words work there too."
              : "This page is for the old one. Reload it to open the new one. Your 24 words work there too."}
          </AlertDescription>
        </Alert>
      )}
      {view.rotateSoon && (
        <Alert>
          <TriangleAlert />
          <AlertTitle>Your key is close to its signing limit</AlertTitle>
          <AlertDescription>
            Rotate it soon. Your address and recovery phrase stay the same.
            <Button
              variant="outline"
              size="sm"
              className="mt-2 flex"
              onClick={() => go("rotate")}
            >
              Rotate key
            </Button>
          </AlertDescription>
        </Alert>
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
              {kindLabel(attempt.kind)} · {statusLabel(attempt)} ·{" "}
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
            {pending && (
              <p>
                Waiting for a block to include it. Do not send it again. The
                network takes one transaction at a time from an account, so the
                next one waits for this one.
              </p>
            )}
            {attempt.status === "delayed" &&
              (attempt.gone ? (
                <p>
                  This may still move everything to a wallet you removed from
                  this device. Only its 24 words open it, so keep them. The next
                  transaction you send from here takes its place.
                </p>
              ) : attempt.seen ? (
                <p>
                  No block has included it yet, but it may still arrive. If you
                  send it again before it does, only one of the two can go
                  through.
                </p>
              ) : (
                <p>{attempt.why}</p>
              ))}
            {attempt.status === "dropped" &&
              (attempt.instead ? (
                <p>
                  Only one of the two could go through, and the earlier one did:{" "}
                  <a
                    className="underline"
                    href={inspector(attempt.instead.hash)}
                    {...inspectorTarget}
                  >
                    {kindLabel(attempt.instead.kind)}, {attempt.instead.label}
                    {attempt.instead.to
                      ? " to " + short(attempt.instead.to)
                      : ""}
                    , {attempt.instead.status}
                  </a>
                  . This one cost nothing.
                </p>
              ) : (
                <p>
                  The account has moved past it, and no block shows it so far.
                  Check your balance before you send it again.
                </p>
              ))}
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
        <p role="alert" className="break-words text-destructive">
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
              {item.to && "→ " + short(item.to)} · {statusLabel(item)}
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
  const reviewed = review && (
    <>
      <ReviewCard review={review} />
      {!state.deployed && (
        <p className="text-sm text-muted-foreground">
          This is the first transaction of your account, so Qrypt creates the
          account on the network first. That takes about 15 seconds more.
        </p>
      )}
    </>
  )
  const actions = (
    <div className="mx-auto grid w-full max-w-xl gap-4">
      {restoring}
      {!(view.restore && (tab === "send" || swapping || tab === "rotate")) && (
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
                        setReplaced(replacement.slot)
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
                <Field data-disabled={busy}>
                  <FieldLabel htmlFor="send-to">Recipient</FieldLabel>
                  <Input
                    id="send-to"
                    placeholder="0x…"
                    autoComplete="off"
                    disabled={busy}
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </Field>
              )}
              <Field data-disabled={busy}>
                <FieldLabel htmlFor="send-amount">Amount</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="send-amount"
                    inputMode="decimal"
                    placeholder="0.00"
                    disabled={busy}
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.trim())}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>test {symbol}</InputGroupText>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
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
                  : "Your account is still being set up. Rotating the key opens once it is ready."}
              </p>
              <Button
                disabled={locked || !active}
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
                  onClick={() => setRevealing(true)}
                >
                  <Eye data-icon="inline-start" />
                  Show my recovery phrase
                </Button>
              )}
              <Dialog open={revealing} onOpenChange={setRevealing}>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Confirm it is you</DialogTitle>
                    <DialogDescription>
                      Anyone who sees the 24 words controls this wallet. Unlock
                      again to show them.
                    </DialogDescription>
                  </DialogHeader>
                  <UnlockForm
                    vault={driver.vault}
                    action="Show"
                    onUnlock={async (unlock) => {
                      setWords(await view.phrase(unlock))
                      setRevealing(false)
                    }}
                  />
                </DialogContent>
              </Dialog>
              {replaced && !stopped && (
                <Alert>
                  <ShieldCheck />
                  <AlertTitle>New phrase saved as Account {replaced}</AlertTitle>
                  <AlertDescription>
                    Your assets are moving there. Open it once the change is
                    included.
                    <a
                      className="mt-2 block underline"
                      href={accounts.accountHref(replaced)}
                      onClick={accounts.leave}
                    >
                      Open Account {replaced}
                    </a>
                  </AlertDescription>
                </Alert>
              )}
              {view.move && (stopped || !replaced) && (
                <Alert>
                  <TriangleAlert />
                  <AlertTitle>
                    Your move to Account {view.move.slot} is not finished
                  </AlertTitle>
                  <AlertDescription>
                    {view.move.sent
                      ? "Your assets are on their way. This closes once the change is included."
                      : "Your new phrase is saved as Account " +
                        view.move.slot +
                        ". Your assets are still in this account."}
                  </AlertDescription>
                </Alert>
              )}
              {stopped && (
                <Button
                  disabled={locked || !active}
                  onClick={() =>
                    void run(async () => {
                      const next = await view.move!.resume()
                      setReplaced(undefined)
                      setReplacement(next)
                      setReview(next.review)
                    })
                  }
                >
                  Continue the move
                </Button>
              )}
              <Button
                variant="outline"
                disabled={locked || !active}
                onClick={() => setReplacing(true)}
              >
                Replace recovery phrase
              </Button>
              {!active && (
                <p className="text-xs text-muted-foreground">
                  Replacing the phrase opens once your account is set up.
                </p>
              )}
              {passkeysAllowedHere() && (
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
      )}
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
        {state.deployed ? "Account on the network" : active ? "Goes on the network with your first payment" : "Setting up"}{" "}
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
            <Button variant="outline" onClick={() => go("phrase")}>
              Recovery phrase
            </Button>
            <Button variant="outline" onClick={() => go("rotate")}>
              Rotate key
            </Button>
          </CardContent>
        )}
      </Card>
      {!extension && (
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
        go={go}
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
        testEth={testEth}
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
        account={account.address}
        chainId={Number(network.chainId)}
        network={network.label}
        assets={[...assets.slice(1), assets[0]]}
        payLinks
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
    rotate: "Review key rotation",
    mint: "Review test tokens",
    sign: "Review app signature",
    sweep: "Review recovery phrase replacement",
  }[intent.kind]
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {intent.kind === "send" ? (
        <>
          <strong>{ticker(intent.value, intent.token)}</strong>
          {intent.token && (
            <p className="text-xs break-all text-muted-foreground">
              Token contract {intent.token.address}
            </p>
          )}
          <p className="font-mono text-xs break-all">{intent.to}</p>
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
            Qrypt creates the new account first. Nothing moves before it exists.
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
                      {t.balance === null
                        ? "Balance could not be read:"
                        : formatUnits(t.balance, t.decimals) + " " + t.symbol}{" "}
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
        {feeLine(review)}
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
