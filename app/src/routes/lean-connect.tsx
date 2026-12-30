import { useEffect, useState } from "react"
import { LogoMark } from "@/components/brand/logo"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { ExternalLinkIcon, TriangleAlertIcon } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useVaultState } from "@/components/vault/use-vault"
import type { Channel } from "@/lib/connect/channel"
import { USER_REJECTED, type QryptRequest } from "@/lib/connect/protocol"
import { CONNECT, reviewLean, type Reviewed } from "@/lib/connect/lean"
import { openWallet, slots } from "@/lib/wallet/registry"
import { AccountMoved } from "@/lib/wallet/driver"
import { networkLabel } from "../../../packages/protocol/src/networks"

export function LeanConnect({ channel }: { channel: Channel | null }) {
  const [request, setRequest] = useState<QryptRequest>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [number, setNumber] = useState(() => slots()[0])
  useEffect(() => {
    channel?.request.then(setRequest, (e) => setError(String(e)))
  }, [channel])
  if (!channel || error || !request)
    return (
      <main className="mx-auto flex max-w-md flex-col gap-4 p-5">
        {error || !channel ? (
          <Alert variant="destructive">
            <AlertTitle>No request</AlertTitle>
            <AlertDescription>
              {error || "Open this page from an app that asks to connect."}
            </AlertDescription>
          </Alert>
        ) : (
          <Skeleton className="h-48 w-full" />
        )}
      </main>
    )
  function finish(response: Parameters<Channel["respond"]>[0]) {
    setBusy(true)
    channel!.respond(response)
    window.setTimeout(() => window.close(), 300)
  }
  const accounts = slots()
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LogoMark className="size-5" />
            Qrypt
            <Badge variant="outline">{networkLabel}</Badge>
          </CardTitle>
          <CardDescription>
            <span className="break-all">{request.origin}</span> is asking your
            wallet.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {accounts.length > 1 && (
            <ToggleGroup
              variant="outline"
              className="flex-wrap"
              value={[String(number)]}
              disabled={busy}
              onValueChange={(v) => v[0] && setNumber(Number(v[0]))}
            >
              {accounts.map((n) => (
                <ToggleGroupItem key={n} value={String(n)}>
                  Account {n}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
          {!number ? (
            <Alert>
              <AlertTitle>No wallet yet</AlertTitle>
              <AlertDescription>
                Create a Hegotá wallet before connecting.
              </AlertDescription>
            </Alert>
          ) : (
            <Approval
              key={number}
              number={number}
              request={request}
              busy={busy}
              reject={() => finish({ id: request.id, error: USER_REJECTED })}
              submit={async (approve) => {
                setBusy(true)
                try {
                  finish({ id: request.id, result: await approve() })
                } catch (e) {
                  finish({
                    id: request.id,
                    error: { code: -32603, message: (e as Error).message },
                  })
                }
              }}
            />
          )}
        </CardContent>
      </Card>
    </main>
  )
}
function Approval({
  number,
  request,
  busy,
  submit,
  reject,
}: {
  number: number
  request: QryptRequest
  busy: boolean
  submit: (approve: () => Promise<unknown>) => void
  reject: () => void
}) {
  const [driver] = useState(
    () => openWallet(new URLSearchParams({ account: String(number) }))!.driver
  )
  const state = useVaultState(driver.vault)
  const [address, setAddress] = useState("")
  const [review, setReview] = useState<Reviewed>()
  /** Connect was pressed before the account was checked. */
  const [held, setHeld] = useState(false)
  const [error, setError] = useState<Error>()
  const [securing, setSecuring] = useState(false)
  useEffect(() => {
    if (state !== "unlocked") return
    let active = true
    const open = async () => {
      const view = await driver.refresh((account) => {
        if (active) setAddress(account.address)
      })
      // A restored account moves to a fresh key before it signs anything.
      if (!view.securing) return view
      setSecuring(true)
      await view.secure()
      return driver.refresh(() => {})
    }
    open()
      .then((view) => reviewLean(request, view))
      .then((next) => {
        if (active) setReview(next)
      })
      .catch((e) => {
        if (active) setError(e as Error)
      })
    return () => {
      active = false
      setHeld(false)
    }
  }, [state, driver, request])
  useEffect(() => {
    if (held && review && !busy && state === "unlocked") submit(review.approve)
  }, [held, review, busy, state, submit])
  const decline = (
    <Button variant="outline" disabled={busy} onClick={reject}>
      Reject
    </Button>
  )
  // A restore takes longer than this window should stay open, so it runs in the wallet itself.
  const restore = (
    <Button
      variant="ghost"
      nativeButton={false}
      render={
        <a
          href={
            (location.protocol === "chrome-extension:" ? "wallet.html" : "/app") +
            "?account=" +
            number +
            "#restore"
          }
          target="_blank"
          rel="noreferrer"
        />
      }
    >
      Restore this wallet in Qrypt
      <ExternalLinkIcon data-icon="inline-end" />
    </Button>
  )
  if (state === "locked")
    return (
      <>
        <UnlockScreen vault={driver.vault} alternative={restore} />
        {decline}
      </>
    )
  if (error)
    return (
      <>
        <Alert variant="destructive">
          <AlertTitle>This request can't be approved</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
        {error instanceof AccountMoved && restore}
        {decline}
      </>
    )
  const checking = (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <Spinner />
      {securing
        ? "Securing your wallet: this account moves to a fresh key first. It takes about a minute."
        : "Checking account…"}
    </div>
  )
  // Only a request to connect can be read before the account is checked. Its address still waits for the check.
  const shown: Omit<Reviewed, "approve"> | undefined =
    review ??
    (address && request.method === "eth_requestAccounts" ? CONNECT : undefined)
  if (state !== "unlocked" || !shown) return checking
  return (
    <>
      <p className="font-mono text-xs break-all text-muted-foreground">
        {address}
      </p>
      <pre className="max-h-72 overflow-auto font-sans text-sm wrap-break-word whitespace-pre-wrap">
        {shown.text}
      </pre>
      {shown.warning && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>Check before you sign</AlertTitle>
          <AlertDescription className="break-words">
            {shown.warning}
          </AlertDescription>
        </Alert>
      )}
      {!review && securing && checking}
      <div className="grid grid-cols-2 gap-2">
        {decline}
        <Button
          disabled={busy || held}
          onClick={() => (review ? submit(review.approve) : setHeld(true))}
        >
          {(busy || held) && <Spinner data-icon="inline-start" />}
          {shown.title}
        </Button>
      </div>
    </>
  )
}
