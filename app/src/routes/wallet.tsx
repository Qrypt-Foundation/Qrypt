import { useCallback, useEffect, useRef, useState } from "react"
import { formatEther, formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem"
import { ArrowUpRight, Binary, Check, Copy, Download, ExternalLink, KeyRound, Lock, RefreshCw, ShieldCheck } from "lucide-react"
import { Wordmark } from "@/components/brand/logo"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { ProtectionChoice } from "@/components/vault/protection-choice"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useKeepAlive, useVaultState } from "@/components/vault/use-vault"
import { ReceiveDialog } from "@/components/wallet/receive-dialog"
import { RestoreDialog } from "@/components/wallet/restore-dialog"
import { passkeysAllowedHere } from "@/lib/passkey"
import { openWallet } from "@/lib/wallet/registry"
import type { Account, View, Review, WalletDriver } from "@/lib/wallet/driver"
import { short } from "@/lib/format"

const extension = location.protocol === "chrome-extension:"
const home = extension ? "wallet.html" : "/app"
const legacy = extension ? "dashboard.html" : "/app?profile=falcon"
/** The inspector is a website page; the extension opens it on the public site. */
const inspector = (hash?: string) =>
  (extension ? "https://www.qrypt.money/inspect" : "/inspect") + (hash ? "?tx=" + hash : "")
const inspectorTarget = extension ? { target: "_blank", rel: "noreferrer" } : {}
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
  const switcher = (
    <nav aria-label="Wallet accounts" className="flex flex-wrap items-center justify-center gap-3 text-sm">
      {saved.map((n) =>
        n === number ? (
          <strong key={n}>Account {n}</strong>
        ) : (
          <a key={n} href={home + "?account=" + n} onClick={() => void vault.lock()} className="underline">
            Account {n}
          </a>
        )
      )}
      {saved.includes(number) && (
        <a className="underline" href={home + "?account=" + (saved[saved.length - 1] + 1)} onClick={() => void vault.lock()}>
          Add account
        </a>
      )}
      <a href={legacy} className="text-muted-foreground underline" onClick={() => void vault.lock()}>
        Falcon demo
      </a>
    </nav>
  )
  const state = useVaultState(vault)
  useKeepAlive(vault, state === "unlocked")
  const [recovering, setRecovering] = useState(false)
  const [failure, setFailure] = useState("")
  const [restore, setRestore] = useState(false)
  if (!state) return null
  if (state === "locked") return <UnlockScreen vault={vault} alternative={switcher} />
  return (
    <main className="min-h-svh bg-lattice px-4 py-6 text-foreground">
      <div className={state === "unlocked" ? "mx-auto flex max-w-4xl flex-col gap-5" : "mx-auto flex max-w-lg flex-col gap-5"}>
        <header className="flex items-center justify-between">
          <Wordmark className="text-xl" />
          <div className="flex items-center gap-2">
            <span className="rounded-full border px-3 py-1 text-xs text-muted-foreground">{network.label} · Test ETH</span>
            <Button size="icon" variant="ghost" aria-label="Open transaction inspector" title="Transaction inspector" nativeButton={false} render={<a href={inspector()} {...inspectorTarget} />}>
              <Binary />
            </Button>
            {state === "unlocked" && (
              <Button size="icon" variant="ghost" aria-label="Lock wallet" onClick={() => void vault.lock()}>
                <Lock />
              </Button>
            )}
          </div>
        </header>
        {state === "none" ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle className="text-xl">Create your Qrypt wallet</CardTitle>
                <CardDescription>
                  Sign with {driver.signature}. Get your address now. Fund it from the public faucet and activate it with your
                  first payment. Fees come from your test ETH.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4">
                <p className="rounded-lg bg-muted p-3 text-sm">
                  Experimental · {network.label} only. Your password or passkey unlocks this device. Save an encrypted file to
                  restore elsewhere. After activation you can opt into encrypted passkey recovery.
                </p>
                <ProtectionChoice
                  disabled={recovering}
                  action="Create"
                  onChosen={async (p) => {
                    await driver.create(p)
                  }}
                />
                {passkeysAllowedHere() && (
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
          </>
        ) : (
          <Balance driver={driver} />
        )}
        {switcher}
      </div>
    </main>
  )
}

function Balance({ driver }: { driver: WalletDriver }) {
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
  const [tab, setTab] = useState<"send" | "swap" | "backup" | "rotate">("send")
  const [currency, setCurrency] = useState("")
  const [output, setOutput] = useState("")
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
  if (!view)
    return (
      <Card>
        <CardContent className="grid gap-3">
          {networkError || "Checking the network and your signing key…"}
          <Button variant="outline" onClick={() => void refresh()}>
            Refresh
          </Button>
          {local && networkError && (
            <>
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
            </>
          )}
        </CardContent>
      </Card>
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
  function switchTo(dest: typeof tab) {
    setTab(dest)
    setAmount("")
    setSponsored(false)
    if (dest === "swap") setOutput(currency ? "" : (holdings[0]?.address ?? ""))
    setReview(undefined)
    setNext(undefined)
    setError("")
    setNote("")
  }
  async function reviewPayment() {
    if (!/^(?:\d+\.?\d*|\.\d+)$/.test(amount) || (amount.split(".")[1]?.length ?? 0) > decimals)
      throw Error("Enter a " + symbol + " amount with up to " + decimals + " decimal places.")
    const value = parseUnits(amount, decimals)
    if (value <= 0n) throw Error("Enter a positive amount.")
    if (currency && !selected) throw Error("Select an available asset.")
    if (swapping) {
      setReview(await view!.swap(value, selected?.address, output ? (output as Address) : undefined))
      return
    }
    if (!isAddress(to.trim())) throw Error("Enter a valid Ethereum address.")
    setReview(view!.payment(getAddress(to.trim()), value, selected?.address, sponsored))
  }
  return (
    <div className="grid items-start gap-5 md:grid-cols-2">
      <div className="grid min-w-0 gap-4">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardDescription>
                {driver.signature} · {active ? "Active" : "Activates on first send"}
              </CardDescription>
              <Button variant="ghost" size="icon" aria-label="Refresh balance" onClick={() => void refresh()}>
                <RefreshCw />
              </Button>
            </div>
            <CardTitle className="text-3xl tracking-tight break-all tabular-nums">{formatEther(state.funds)} ETH</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            {holdings.map((asset) => (
              <div key={asset.address} className="flex items-center justify-between text-sm">
                <a
                  className="underline underline-offset-4"
                  target="_blank"
                  rel="noreferrer"
                  href={network.explorer + "/address/" + asset.address}
                >
                  {asset.symbol}
                </a>
                <span className="tabular-nums">
                  {asset.balance === null ? "Unavailable" : formatUnits(asset.balance, asset.decimals)}
                </span>
              </div>
            ))}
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
            <Button variant="outline" onClick={() => setReceive(true)}>
              Receive
            </Button>
            <ReceiveDialog
              open={receive}
              onOpenChange={setReceive}
              account={account.address}
              chainId={Number(network.chainId)}
              network={network.label}
              assets={[{ kind: "eth" }, ...holdings.map((t) => ({ ...t, kind: "erc20" as const }))]}
            />
            {!active &&
              (backed ? (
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
              ))}
            <p className="text-xs text-muted-foreground">
              {active
                ? "This address is a deployed contract. Receive test ETH by transfer."
                : "The public faucet needs an address without code. Copy this address and claim test ETH before activation."}
            </p>
          </CardContent>
        </Card>
        {networkError && (
          <p role="alert" className="text-sm break-words text-destructive">
            {networkError}
          </p>
        )}
        {attempt && (
          <Card>
            <CardContent className="grid gap-1 text-sm">
              <a
                className="flex items-center gap-1 underline"
                target="_blank"
                rel="noreferrer"
                href={network.explorer + "/tx/" + attempt.hash}
              >
                {attempt.kind === "rotate"
                  ? "Rotation"
                  : attempt.kind === "swap"
                    ? "Swap"
                    : attempt.kind === "mint"
                      ? "Claim"
                      : "Payment"}{" "}
                · {attempt.status} · {short(attempt.hash)}
                <ExternalLink className="size-3" />
              </a>
              <span>
                {attempt.label}
                {attempt.to ? " to " + short(attempt.to) : ""}
              </span>
              {attempt.fee && <span>Fee {attempt.fee}</span>}
              <a className="flex items-center gap-1 text-muted-foreground underline" href={inspector(attempt.hash)} {...inspectorTarget}>
                <Binary className="size-3" />
                Inspect frames, payer and fees
              </a>
              {attempt.status === "unconfirmed" && <p>Token transfer unconfirmed. Check the explorer before retrying.</p>}
              {pending && <p>Checking for inclusion. Do not send again.</p>}
              {attempt.status === "failed" && (
                <p>Execution failed. Fees may have been charged. Check the balance and account status before retrying.</p>
              )}
            </CardContent>
          </Card>
        )}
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
              href={network.explorer + "/tx/" + item.hash}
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
        {view.history.length > 1 && (
          <details className="rounded-xl border p-4 text-sm">
            <summary className="cursor-pointer">Earlier activity on this device</summary>
            {view.history.slice(1).map((item) => (
              <a
                key={item.hash}
                target="_blank"
                rel="noreferrer"
                href={network.explorer + "/tx/" + item.hash}
                className="mt-3 block border-t pt-3"
              >
                {item.label} {item.to && "→ " + short(item.to)} · {item.status}
                <div className="text-xs text-muted-foreground">
                  {short(item.hash)} {item.block && "· Block " + item.block} {item.fee && "· Fee " + item.fee}
                </div>
              </a>
            ))}
          </details>
        )}
      </div>
      <div className="grid min-w-0 gap-4">
        <nav className="grid grid-cols-4 gap-1 rounded-xl bg-muted p-1">
          {(["send", "swap", "backup", "rotate"] as const).map((name) => (
            <Button key={name} variant={tab === name ? "default" : "ghost"} disabled={busy} onClick={() => switchTo(name)}>
              {name === "send" ? "Send" : name === "swap" ? "Swap" : name === "backup" ? "Backup" : "Rotate"}
            </Button>
          ))}
        </nav>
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
                      value={output}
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
                {!swapping && active && (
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
                <Button disabled={locked || !active} onClick={() => void run(async () => setNext(await view.prepareRotation()))}>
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
            {active && tab === "backup" && passkeysAllowedHere() && (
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
            {error && (
              <p role="alert" className="break-all text-destructive">
                {error}
              </p>
            )}
            {note && <p role="status">{note}</p>}
          </CardContent>
        </Card>
        {active && (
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
        <p className="text-center text-xs text-muted-foreground">Experimental · Block {state.block} · Use test ETH only</p>
      </div>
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
      <h2 className="text-lg font-semibold">{pending ? "Back up your next key" : "Encrypted backup"}</h2>
      <p className="text-muted-foreground">
        Use a separate password of at least 10 characters. Download the file and reopen it here to confirm it restores the right
        key. Use only one signing device.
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
