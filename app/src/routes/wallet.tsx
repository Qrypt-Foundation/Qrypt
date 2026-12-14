import { DriverDashboard } from "@/components/dashboard/driver-dashboard"
import { DriverMobile } from "@/components/mobile/driver-mobile"
import { AssetList } from "@/components/wallet/asset-list"
import { BalanceHero } from "@/components/wallet/balance-hero"
import { useMediaQuery } from "@/hooks/use-media-query"
import type { AccountMenu, Section } from "@/lib/wallet/shell"
import type { PaymentRequest } from "@/lib/payment-request"
import { useCallback, useEffect, useRef, useState } from "react"
import { formatEther, formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem"
import {
  ArrowUpRight,
  Binary,
  Check,
  ChevronsUpDown,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react"
import { LogoMark, Wordmark } from "@/components/brand/logo"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AccountAvatar, AccountSwitcher } from "@/components/wallet/account-switcher"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast, Toaster } from "@/components/ui/toast"
import { ProtectionChoice } from "@/components/vault/protection-choice"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useKeepAlive, useVaultState } from "@/components/vault/use-vault"
import { ReceiveDialog } from "@/components/wallet/receive-dialog"
import { RestoreDialog } from "@/components/wallet/restore-dialog"
import { passkeysAllowedHere } from "@/lib/passkey"
import { openWallet } from "@/lib/wallet/registry"
import type { Account, Activity, View, Review, WalletDriver } from "@/lib/wallet/driver"
import { short, shortFee } from "@/lib/format"

const extension = location.protocol === "chrome-extension:"
const home = extension ? "wallet.html" : "/app"
const toolbar = extension && location.pathname.endsWith("/popup.html")
const legacy = toolbar ? "popup.html?profile=falcon" : extension ? "dashboard.html" : "/app?profile=falcon"
/** The inspector is a website page; the extension opens it on the public site. */
const inspector = (hash?: string) =>
  (extension ? "https://www.qrypt.money/inspect" : "/inspect") + (hash ? "?network=hegota&tx=" + hash : "")
const inspectorTarget = extension ? { target: "_blank", rel: "noreferrer" } : {}
const kindLabel = (kind: Activity["kind"]) =>
  kind === "rotate" ? "Rotation" : kind === "swap" ? "Swap" : kind === "mint" ? "Claim" : "Payment"
const message = (e: unknown) => (e instanceof Error ? e.message : "Could not complete this action.")
export default function WalletPage() {
  const [wallet] = useState(() => openWallet(new URLSearchParams(location.search)))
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
function Wallet({ number, driver, slots }: NonNullable<ReturnType<typeof openWallet>>) {
  const { vault, network } = driver
  const saved = slots()
  const base = home + (driver.archive ? "?profile=daisugi&" : "?")
  const accounts: AccountMenu = {
    current: number,
    saved,
    accountHref: (n) => base + "account=" + n,
    addHref: saved.includes(number) ? base + "account=" + (saved[saved.length - 1] + 1) : undefined,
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
  if (!state) return null
  if (state === "locked")
    return (
      <UnlockScreen
        vault={vault}
        alternative={
          <AccountSwitcher
            menu={accounts}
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

  if (state === "unlocked") return <Balance driver={driver} accounts={accounts} />
  return (
    <main className="min-h-svh bg-lattice px-4 py-6 text-foreground">
      <div className="mx-auto flex max-w-lg flex-col gap-5">
        <header className="flex items-center justify-between">
          <Wordmark className="text-xl" />
          <div className="flex items-center gap-2">
            <span className="rounded-full border px-3 py-1 text-xs text-muted-foreground">{network.label} · Test ETH</span>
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
            <CardTitle className="text-xl">{driver.archive ? "Daisugi archive" : "Create your Qrypt wallet"}</CardTitle>
            <CardDescription>
              {driver.archive
                ? "Daisugi is retired. Restore a local backup for export only. Its onchain key status cannot be confirmed."
                : "Create a fresh leanSPHINCS key. Verify your backup, claim test ETH and activate the account on your first payment."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <p className="rounded-lg bg-muted p-3 text-sm">
              Experimental · {network.label} only. Your password or passkey unlocks this device. Save an encrypted file to
              restore elsewhere. Use one signing device. Keep your Daisugi backup separately.
            </p>
            {!driver.archive && (
              <ProtectionChoice
                disabled={recovering}
                action="Create"
                onChosen={async (p) => {
                  await driver.create(p)
                }}
              />
            )}
            {!driver.archive && !driver.nativeProof && passkeysAllowedHere() && (
              <Button
                disabled={recovering}
                variant="outline"
                onClick={async () => {
                  setRecovering(true)
                  try {
                    await driver.recover()
                  } catch (e) {
                    setFailure(message(e))
                  } finally {
                    setRecovering(false)
                  }
                }}
              >
                Recover with passkey
              </Button>
            )}
            {failure && <p role="alert">{failure}</p>}
            <Button disabled={recovering} variant="outline" onClick={() => setRestore(true)}>
              Restore from a backup
            </Button>
          </CardContent>
        </Card>
        <RestoreDialog
          open={restore}
          onOpenChange={setRestore}
          needsVault
          onRestore={async (file, password, protection) => {
            if (!protection) throw Error("Choose how to unlock this device.")
            await driver.restore(file, password, protection)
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
              {driver.archive ? "Open Hegotá" : "Daisugi retired · access backups"}
            </a>
            {" · "}
            <a className="underline underline-offset-4 hover:text-foreground" href={legacy}>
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
    case "backup":
    case "activity":
    case "settings":
    case "hood":
      return hash
    default:
      return "portfolio"
  }
}
function Balance({ driver, accounts }: { driver: WalletDriver; accounts: AccountMenu }) {
  const phone = useMediaQuery("(max-width: 767px)")
  const { network } = driver
  const [transfers, setTransfers] = useState<Awaited<ReturnType<View["transfers"]>>>()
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
  const [next, setNext] = useState<Awaited<ReturnType<View["prepareRotation"]>>>()
  const [tab, setTab] = useState<Section>(sectionFromHash)
  const [currency, setCurrency] = useState("")
  const [output, setOutput] = useState<string>()
  const [sponsored, setSponsored] = useState(false)
  const [verified, setVerified] = useState("")
  const [copied, setCopied] = useState(false)
  const last = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++last.current
    try {
      const snapshot = await driver.refresh((a) => {
        if (request === last.current) setLocal(a)
      })
      if (request === last.current) {
        setView(snapshot)
        setNetworkError("")
      }
    } catch (e) {
      if (request === last.current) setNetworkError(message(e))
    }
  }, [driver])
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
    setNext(undefined)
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
  const seen = useRef<{ address: Address; hash?: string; status?: Activity["status"] }>(undefined)
  useEffect(() => {
    if (!view) return
    const latest = view.attempt
    const before = seen.current
    seen.current = { address: view.account.address, hash: latest?.hash, status: latest?.status }
    if (!before || before.address !== view.account.address || latest?.status !== "included") return
    if (before.hash === latest.hash && before.status === "included") return
    toast.add({
      type: "success",
      title: kindLabel(latest.kind) + " included",
      description: latest.label + (latest.to ? " to " + short(latest.to) : ""),
      actionProps: {
        children: "Inspect",
        onClick: () => window.open(inspector(latest.hash), extension ? "_blank" : "_self"),
      },
    })
  }, [view])
  function switchTo(dest: Section) {
    // File pickers and downloads can close an extension popup mid-backup.
    if (toolbar && (dest === "backup" || dest === "rotate")) {
      window.open(home + location.search + "#" + dest, "_blank", "noopener")
      return
    }
    if (dest !== tab) history.pushState(null, "", "#" + dest)
    change(dest)
  }
  const lock = () => void driver.vault.lock()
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
            {slow ? "Still connecting to " + driver.network.label + "…" : "Loading your wallet…"}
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
            <AlertTitle>{driver.archive ? "Daisugi archive" : "Could not load your wallet"}</AlertTitle>
            <AlertDescription className="break-words">{networkError}</AlertDescription>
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
          {local && (
            <Card>
              <CardContent className="grid gap-3 text-sm">
                <p>Save the key on this device. Its onchain status is unconfirmed. Keep any newer backup too.</p>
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
  const { account, state, attempt, holdings } = view
  const selected = holdings.find((t) => t.address === currency)
  const symbol = selected?.symbol ?? "ETH"
  const decimals = selected?.decimals ?? 18
  const options = (
    <>
      <option value="">ETH</option>
      {holdings.map((t) => (
        <option key={t.address} value={t.address} disabled={t.balance === null}>
          {t.symbol}
        </option>
      ))}
    </>
  )
  const swapping = tab === "swap"
  const pending = attempt?.status === "pending"
  const locked = busy || !!networkError || pending
  const active = state.active
  const backed = verified === account.keyId

  const outputAddress = output ?? (currency ? "" : (holdings[0]?.address ?? ""))
  function prefill(req: PaymentRequest) {
    if (busy) return
    switchTo("send")
    setCurrency("")
    const symbol = (req.asset ?? (req.amount ? "USDC" : "ETH")).toLowerCase()
    if (symbol !== "eth") {
      const token = holdings.find((t) => t.address.toLowerCase() === symbol || t.symbol.toLowerCase() === symbol)
      if (!token || token.balance === null) {
        setError("This payment requests an unavailable asset.")
        return
      }
      setCurrency(token.address)
    }
    setTo(req.to)
    setAmount(req.amount ?? "")
  }
  async function reviewPayment() {
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(amount) || (amount.split(".")[1]?.length ?? 0) > decimals)
      throw Error("Enter a " + symbol + " amount with up to " + decimals + " decimal places.")
    const value = parseUnits(amount, decimals)
    if (value <= 0n) throw Error("Enter a positive amount.")
    if (currency && !selected) throw Error("Select an available asset.")
    if (swapping) {
      setReview(await view!.swap(value, selected?.address, outputAddress ? (outputAddress as Address) : undefined))
      return
    }
    if (!isAddress(to.trim())) throw Error("Enter a valid Ethereum address.")
    setReview(view!.payment(getAddress(to.trim()), value, selected?.address, sponsored))
  }

  const Shell = phone ? DriverMobile : DriverDashboard
  const assets = [{ kind: "eth" as const }, ...holdings.map((t) => ({ ...t, kind: "erc20" as const }))]
  const balances = { eth: state.funds, ...Object.fromEntries(holdings.map((t) => [t.address.toLowerCase(), t.balance])) }
  const funding = (
    <Card>
      <CardContent className="grid min-w-0 gap-3 text-sm">
        <CardDescription>{driver.signature} · Activates on first send</CardDescription>
        <button
          className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 text-left font-mono text-xs"
          aria-label="Copy address"
          onClick={() =>
            void run(async () => {
              await navigator.clipboard.writeText(account.address)
              setCopied(true)
              setTimeout(() => setCopied(false), 1800)
            })
          }
        >
          <span className="break-all">{account.address}</span>
          {copied ? <Check className="size-4 shrink-0" /> : <Copy className="size-4 shrink-0" />}
        </button>
        {backed ? (
          <a
            className="inline-flex items-center gap-1 underline underline-offset-4"
            href={network.faucet}
            target="_blank"
            rel="noreferrer"
          >
            Open {network.label} faucet <ExternalLink className="size-4" />
          </a>
        ) : (
          <Button variant="outline" disabled={busy} onClick={() => switchTo("backup")}>
            <Download />
            Verify a backup before funding
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Copy this address and claim Hegotá test ETH before activation. Never send real funds.
        </p>
      </CardContent>
    </Card>
  )

  const portfolio = (
    <>
      <BalanceHero
        account={account.address}
        eth={driver.nativeProof ? state.funds : undefined}
        usdc={holdings.find((t) => t.symbol === "USDC")?.balance}
        onReceive={() => setReceive(true)}
        onSend={() => switchTo("send")}
        onSwap={driver.nativeProof ? undefined : () => switchTo("swap")}
      />
      {!active && funding}
      <Card>
        <CardHeader>
          <CardTitle>Assets</CardTitle>
        </CardHeader>
        <CardContent>
          <AssetList assets={assets} holdings={balances} />
        </CardContent>
      </Card>
    </>
  )
  const status = (
    <>
      <p className="text-xs text-muted-foreground">Experimental · {network.label} · Use test ETH only</p>
      {networkError && (
        <p role="alert" className="text-sm break-words text-destructive">
          {networkError}
        </p>
      )}
      {attempt && attempt.status !== "included" && (
        <Card>
          <CardContent className="grid gap-1 text-sm">
            <a className="flex items-center gap-1 underline" target="_blank" rel="noreferrer" href={inspector(attempt.hash)}>
              {kindLabel(attempt.kind)} · {attempt.status} · {short(attempt.hash)}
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
            {attempt.status === "unconfirmed" && <p>Transfer unconfirmed. Check the explorer before retrying.</p>}
            {pending && <p>Checking for inclusion. Do not send again.</p>}
            {attempt.status === "failed" && (
              <p>Execution failed. Fees may have been charged. Check the balance and account status before retrying.</p>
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
              {kindLabel(item.kind)} · {item.label} {item.to && "→ " + short(item.to)} · {item.status}
              <div className="text-xs text-muted-foreground">
                {short(item.hash)} {item.block && "· Block " + item.block} {item.fee && "· Fee " + shortFee(item.fee)}
              </div>
            </a>
          ))}
        </section>
      ) : (
        <p>No payments on this device yet.</p>
      )}
      {!driver.nativeProof && (
        <details className="rounded-xl border p-4 text-sm">
          <summary className="cursor-pointer">Onchain token activity</summary>
          <p className="my-2 text-xs text-muted-foreground">
            Up to 50 USDC and tEUR transfers in the last 10,000 blocks. Includes sponsor repayments.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || !!networkError}
            onClick={() => void run(async () => setTransfers(await view.transfers()))}
          >
            Load transfers
          </Button>
          {transfers?.length === 0 && <p>No recent token transfers.</p>}
          {transfers?.map((item) => (
            <a
              key={item.id}
              href={inspector(item.hash)}
              className="mt-3 block border-t pt-3"
              target="_blank"
              rel="noreferrer"
            >
              {item.outgoing ? "Sent" : "Received"} {item.label} {item.outgoing ? "to" : "from"} {short(item.other)}
              <div className="text-xs text-muted-foreground">
                Block {item.block} · {short(item.hash)}
              </div>
            </a>
          ))}
        </details>
      )}
    </div>
  )

  const actions = (
    <div className="mx-auto grid w-full max-w-xl gap-4">
      <Card>
        <CardContent className="grid gap-4">
          {review ? (
            <>
              <h2 className="text-lg font-semibold">
                {review.intent.kind === "send"
                  ? "Review payment"
                  : review.intent.kind === "swap"
                    ? "Review swap"
                    : "Review rotation"}
              </h2>
              {review.intent.kind === "send" ? (
                <>
                  <strong>
                    {formatUnits(review.intent.value, review.intent.token?.decimals ?? 18)}{" "}
                    {review.intent.token?.symbol ?? "ETH"}
                  </strong>
                  {review.intent.token && <p className="text-xs break-all">Token contract {review.intent.token.address}</p>}
                  <p className="font-mono text-xs break-all">{review.intent.to}</p>
                </>
              ) : review.intent.kind === "swap" ? (
                <>
                  <strong>
                    {formatUnits(review.intent.value, review.intent.input?.decimals ?? 18)}{" "}
                    {review.intent.input?.symbol ?? "ETH"} →{" "}
                    {formatUnits(review.intent.expected, review.intent.output?.decimals ?? 18)}{" "}
                    {review.intent.output?.symbol ?? "ETH"}
                  </strong>
                  <p>
                    Minimum received {formatUnits(review.intent.minimum, review.intent.output?.decimals ?? 18)}{" "}
                    {review.intent.output?.symbol ?? "ETH"} · 0.5% slippage
                  </p>
                  <p className="text-xs">
                    Uniswap v4 · Expires {new Date(Number(review.intent.deadline) * 1000).toLocaleTimeString()}.{" "}
                    {review.intent.input && "Approves the exact input through Permit2 in the atomic swap."}
                  </p>
                </>
              ) : (
                <p>
                  This replaces the current key. Only the new backup will work after inclusion. Save passkey recovery again
                  after the change.
                </p>
              )}
              <p>
                {review.activates ? "Includes account activation. " : ""}
                {review.sponsorFee
                  ? "Sponsor repayment " + formatUnits(review.sponsorFee, 6) + " USDC, even if the transfer fails."
                  : "Maximum fee " + formatEther(review.maximumFee) + " ETH"}
              </p>
              <Button
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    try {
                      await review.approve()
                      setAmount("")
                      setTo("")
                      setNext(undefined)
                      switchTo("send")
                    } finally {
                      setReview(undefined)
                      await refresh()
                    }
                  })
                }
              >
                {busy ? <Spinner /> : <ShieldCheck />}Sign and send
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => setReview(undefined)}>
                Back
              </Button>
            </>
          ) : tab === "send" || swapping ? (
            <>
              <label className="grid gap-2">
                {swapping ? "Pay with" : "Asset"}
                <select
                  className="rounded-md border bg-background p-2"
                  disabled={busy}
                  value={currency}
                  onChange={(e) => {
                    if (swapping && e.target.value === outputAddress) setOutput(currency)
                    setCurrency(e.target.value)
                    setAmount("")
                  }}
                >
                  {options}
                </select>
              </label>
              {swapping ? (
                <label className="grid gap-2">
                  Receive asset
                  <select
                    className="rounded-md border bg-background p-2"
                    disabled={busy}
                    value={outputAddress}
                    onChange={(e) => setOutput(e.target.value)}
                  >
                    {options}
                  </select>
                </label>
              ) : (
                <label className="grid gap-2">
                  Recipient
                  <Input placeholder="0x…" value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
              )}
              <label className="grid gap-2">
                Amount in test {symbol}
                <Input inputMode="decimal" placeholder="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              {!driver.nativeProof && !swapping && active && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={sponsored} onChange={(e) => setSponsored(e.target.checked)} />
                  Pay gas in USDC via Qrypt
                </label>
              )}
              <Button disabled={locked || !amount || (!swapping && !to)} onClick={() => void run(reviewPayment)}>
                <ArrowUpRight />
                {swapping ? "Get swap quote" : "Review payment"}
              </Button>
            </>
          ) : tab === "rotate" && !next ? (
            <>
              <h2 className="text-lg font-semibold">Replace the signing key</h2>
              <p>
                {active
                  ? "Keep your address. Save and verify the next key before signing the change. Your current key stays active until the rotation succeeds."
                  : "Send your first payment before rotating the key."}
              </p>
              <Button
                disabled={locked || !active}
                onClick={() => void run(async () => setNext(await view.prepareRotation()))}
              >
                <KeyRound />
                Prepare new key
              </Button>
            </>
          ) : (
            <Backup
              driver={driver}
              key={(next?.account ?? account).keyId}
              target={next?.account ?? account}
              pending={!!next}
              busy={busy}
              run={run}
              onVerified={() => {
                if (next) setReview(next.review())
                else {
                  setVerified(account.keyId)
                  setNote("Backup verified. Store the file separately from your password.")
                }
              }}
            />
          )}
          {!driver.nativeProof && active && tab === "backup" && passkeysAllowedHere() && (
            <>
              <p className="text-xs">
                Optional recovery stores an encrypted key and your public address with Qrypt. Save again after each key
                rotation. Keep your file backup.
              </p>
              <Button
                variant="outline"
                disabled={locked}
                onClick={() =>
                  void run(async () => {
                    await view.saveRecovery()
                    setNote("Encrypted passkey recovery saved.")
                  })
                }
              >
                Save passkey recovery
              </Button>
            </>
          )}
        </CardContent>
      </Card>

      {tab === "backup" && backed && !active && funding}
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
        href={network.explorer}
        title="Open network explorer"
      >
        {account.address}
      </a>
      <p>
        {active ? "Account deployed" : "Deploys on first payment"} · {formatEther(state.funds)} ETH
      </p>
      {active && (
        <p className="text-xs text-muted-foreground">This account is deployed. Receive additional test ETH by transfer.</p>
      )}
      <a className="underline" href={inspector(attempt?.hash)} {...inspectorTarget}>
        Open transaction inspector
      </a>
      {!driver.nativeProof && active && (
        <Button
          variant="outline"
          disabled={locked}
          onClick={() =>
            void run(async () => {
              await view.checkProof()
              setNote("ERC-1271 proof verified by your account on " + network.label + ".")
            })
          }
        >
          <ShieldCheck />
          Check app signature
        </Button>
      )}
    </div>
  )
  const settings = (
    <Card>
      <CardHeader>
        <CardTitle>Wallet protection</CardTitle>
        <CardDescription>
          Keep an encrypted file backup. This devnet profile has no rotation or server recovery.
        </CardDescription>
      </CardHeader>
      {!phone && (
        <CardContent className="grid gap-3">
          <Button variant="outline" onClick={() => switchTo("backup")}>
            Manage backup and recovery
          </Button>
          {!driver.nativeProof && (
            <Button variant="outline" onClick={() => switchTo("rotate")}>
              Replace signing key
            </Button>
          )}
        </CardContent>
      )}
    </Card>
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
          if (!open && location.hash === "#receive") history.replaceState(null, "", "#portfolio")
        }}
        account={account.address}
        chainId={Number(network.chainId)}
        network={network.label}
        assets={assets}
      />
    </>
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
      <h2 className="text-lg font-semibold">{pending ? "Back up your next key" : "Encrypted backup"}</h2>
      <p className="text-muted-foreground">
        Use a separate password of at least 10 characters. Download the file and reopen it here to confirm it restores the
        right key. Use only one signing device.
      </p>
      <label className="grid gap-2">
        Backup password
        <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </label>
      <Button
        disabled={busy || password.length < 10}
        variant="outline"
        onClick={() => void run(() => driver.backup(password, pending))}
      >
        <Download />
        Download backup
      </Button>
      <label className="grid gap-2">
        Reopen backup file
        <Input type="file" accept=".json" onChange={(e) => setFile(e.target.files?.[0])} />
      </label>
      <Button
        disabled={busy || !file || password.length < 10}
        onClick={() =>
          void run(async () => {
            await driver.verifyBackup(file!, password, target)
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
