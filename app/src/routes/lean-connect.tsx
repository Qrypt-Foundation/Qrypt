import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { UnlockScreen } from "@/components/vault/unlock-screen"
import { useVaultState } from "@/components/vault/use-vault"
import type { Channel } from "@/lib/connect/channel"
import { USER_REJECTED, type QryptRequest } from "@/lib/connect/protocol"
import { reviewLean } from "@/lib/connect/lean"
import { openWallet, slots } from "@/lib/wallet/registry"

export function LeanConnect({ channel }: { channel: Channel | null }) {
  const [request, setRequest] = useState<QryptRequest>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [number, setNumber] = useState(() => slots()[0])
  useEffect(() => {
    channel?.request.then(setRequest, (e) => setError(String(e)))
  }, [channel])
  if (!channel || error || !request)
    return <p className="p-6">{error || (!channel ? "No request." : "Waiting for request…")}</p>
  function finish(response: Parameters<Channel["respond"]>[0]) {
    setBusy(true)
    channel!.respond(response)
    window.setTimeout(() => window.close(), 300)
  }
  return (
    <main className="mx-auto grid max-w-md gap-4 p-5">
      <h1 className="text-lg font-semibold">Qrypt · Hegotá devnet-0</h1>
      <p className="break-all">{request.origin}</p>
      <div className="flex flex-wrap gap-2">
        {slots().map((n) => (
          <Button key={n} variant={number === n ? "default" : "outline"} disabled={busy} onClick={() => setNumber(n)}>
            Account {n}
          </Button>
        ))}
      </div>
      <Button disabled={busy} variant="outline" onClick={() => finish({ id: request.id, error: USER_REJECTED })}>
        Reject
      </Button>
      {!number ? (
        <p>Create a Hegotá wallet before connecting.</p>
      ) : (
        <Approval
          key={number}
          number={number}
          request={request}
          busy={busy}
          submit={async (approve) => {
            setBusy(true)
            try {
              finish({ id: request.id, result: await approve() })
            } catch (e) {
              finish({ id: request.id, error: { code: -32603, message: (e as Error).message } })
            }
          }}
        />
      )}
    </main>
  )
}
function Approval({
  number,
  request,
  busy,
  submit,
}: {
  number: number
  request: QryptRequest
  busy: boolean
  submit: (approve: () => Promise<unknown>) => void
}) {
  const [driver] = useState(() => openWallet(new URLSearchParams({ account: String(number) }))!.driver)
  const state = useVaultState(driver.vault)
  const [review, setReview] = useState<ReturnType<typeof reviewLean> & { address: string }>()
  const [error, setError] = useState("")
  useEffect(() => {
    if (state !== "unlocked") return
    let active = true
    driver
      .refresh(() => {})
      .then((view) => {
        if (active) setReview({ ...reviewLean(request, view), address: view.account.address })
      })
      .catch((e) => {
        if (active) setError(e.message)
      })
    return () => {
      active = false
    }
  }, [state, driver, request])
  if (state === "locked") return <UnlockScreen vault={driver.vault} />
  if (state !== "unlocked" || error || !review) return <p>{error || "Checking account…"}</p>
  return (
    <>
      <p className="font-mono text-xs break-all">{review.address}</p>
      <pre className="text-sm break-all whitespace-pre-wrap">{review.text}</pre>
      <Button disabled={busy} onClick={() => submit(review.approve)}>
        {review.title}
      </Button>
    </>
  )
}
