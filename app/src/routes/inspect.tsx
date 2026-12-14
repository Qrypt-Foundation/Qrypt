import { useCallback, useEffect, useRef, useState } from "react"
import { ArrowLeftIcon, ShieldCheckIcon, WalletIcon } from "lucide-react"
import type { Hex } from "viem"
import { Wordmark } from "@/components/brand/logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { TooltipProvider } from "@/components/ui/tooltip"
import { InputPanel, type Mode } from "@/components/tx-inspector/input-panel"
import { Result, type ResultProps } from "@/components/tx-inspector/result"
import { alsoDecodesAs, decodeAs, describeError, isTxHash, parseRaw, REVISIONS, type Revision } from "@/lib/inspect/decode"
import { lookup } from "@/lib/inspect/lookup"
import { checkVector, type Vector } from "@/lib/inspect/vectors"

function setQuery(tx?: string, network?: Revision) {
  const url = new URL(location.href)
  if (network) url.searchParams.set("network", network)
  if (tx) url.searchParams.set("tx", tx)
  else url.searchParams.delete("tx")
  history.replaceState(null, "", url.pathname + url.search)
}

const readTx = () => new URLSearchParams(location.search).get("tx")?.trim() ?? ""

export default function InspectPage() {
  const [initialTx] = useState(readTx)
  const [initialNetwork] = useState<Revision>(() =>
    new URLSearchParams(location.search).get("network") === "daisugi" ||
    (initialTx && !new URLSearchParams(location.search).has("network"))
      ? "daisugi"
      : "hegota"
  )
  const [network, setNetwork] = useState<Revision>(initialNetwork)
  const [mode, setMode] = useState<Mode>("lookup")
  const [hash, setHash] = useState(initialTx)
  const [looking, setLooking] = useState(false)
  const [lookupError, setLookupError] = useState<string>()
  const [revision, setRevision] = useState<Revision>("daisugi")
  const [raw, setRaw] = useState("")
  const [decodeError, setDecodeError] = useState<{ message: string; other?: Revision }>()
  const [result, setResult] = useState<ResultProps>()
  const inflight = useRef<AbortController>(null)
  const resultRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    document.title = "Frame transaction inspector · Qrypt"
  }, [])

  const reveal = () => requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }))

  const runLookup = useCallback(async (input: string, net: Revision) => {
    const h = input.trim()
    setLookupError(undefined)
    if (!isTxHash(h)) {
      setLookupError("A transaction hash is 0x followed by 64 hex digits.")
      return
    }
    inflight.current?.abort()
    const controller = new AbortController()
    inflight.current = controller
    setLooking(true)
    setResult(undefined)
    setNetwork(net)
    setQuery(h, net)
    try {
      const live = await lookup(h as Hex, controller.signal, net === "hegota")
      if (controller.signal.aborted) return
      setResult({
        tx: live.tx,
        hash: live.hash,
        receipt: live.receipt,
        pending: !live.receipt,
        raw: live.raw,
        origin:
          (live.archived ? "Archived " : "") +
          REVISIONS[net].label +
          (live.receipt ? ` block ${live.receipt.block.number.toLocaleString()}` : " mempool"),
      })
      reveal()
    } catch (e) {
      if (controller.signal.aborted) return
      setLookupError(
        e instanceof DOMException && e.name === "TimeoutError"
          ? "The selected RPC did not answer in 15 seconds."
          : describeError(e)
      )
    } finally {
      if (inflight.current === controller) setLooking(false)
    }
  }, [])

  const runDecode = (rev: Revision, input: string, vector?: Vector) => {
    inflight.current?.abort()
    setLooking(false)
    setDecodeError(undefined)
    setResult(undefined)
    setQuery()
    let bytes: Hex
    try {
      bytes = parseRaw(input)
    } catch (e) {
      setDecodeError({ message: describeError(e) })
      return
    }
    try {
      const tx = decodeAs(rev, bytes)
      if (vector) tx.findings.unshift(checkVector(vector, tx))
      setResult({ tx, raw: bytes, origin: vector ? `Bundled vector · ${vector.label}` : "Pasted bytes" })
      reveal()
    } catch (e) {
      setDecodeError({ message: `${REVISIONS[rev].label}: ${describeError(e)}`, other: alsoDecodesAs(rev, bytes) })
    }
  }

  useEffect(() => {
    // Deferred so StrictMode's mount-unmount-mount starts one lookup, not two.
    const timer = initialTx ? setTimeout(() => void runLookup(initialTx, initialNetwork)) : undefined
    return () => {
      clearTimeout(timer)
      inflight.current?.abort()
    }
  }, [initialTx, initialNetwork, runLookup])

  return (
    <TooltipProvider>
      <div className="flex min-h-svh flex-col bg-background text-foreground">
        <header className="sticky top-0 z-10 border-b bg-background/85 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
            <a href="/" aria-label="Qrypt home" className="flex items-center gap-3">
              <Wordmark />
              <span className="hidden font-mono text-xs tracking-widest text-muted-foreground uppercase sm:inline">
                Inspector
              </span>
            </a>
            <div className="flex items-center gap-1 sm:gap-2">
              <Badge variant="outline">Read only</Badge>
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href="/" />}
                className="hidden sm:inline-flex"
              >
                <ArrowLeftIcon data-icon="inline-start" />
                Home
              </Button>
              <Button variant="outline" size="sm" nativeButton={false} render={<a href="/app" />}>
                <WalletIcon data-icon="inline-start" />
                Wallet
              </Button>
            </div>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-6xl min-w-0 flex-col gap-6 px-4 py-8 sm:px-6">
          <div className="flex flex-col gap-2">
            <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
              For client and protocol developers
            </span>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Frame transaction inspector</h1>
            <p className="max-w-3xl text-sm text-muted-foreground">
              Decode EIP-8141 envelopes, see who pays, which VERIFY frames approve execution or payment, which frames share
              an atomic batch, and what the receipt says happened. Every value is tagged as decoded, reported by the node,
              derived, or inferred.
            </p>
          </div>
          <InputPanel
            mode={mode}
            onMode={(next) => {
              inflight.current?.abort()
              setLooking(false)
              setResult(undefined)
              setQuery()
              setMode(next)
            }}
            onUpgrade={(bytes, title, scroll) => {
              setResult({ tx: decodeAs("daisugi", bytes), raw: bytes, origin: "Upgrade replay · " + title })
              if (scroll) reveal()
            }}
            network={network}
            onNetwork={setNetwork}
            hash={hash}
            onHash={setHash}
            onLookup={(h, net) => void runLookup(h, net ?? network)}
            looking={looking}
            lookupError={lookupError}
            revision={revision}
            onRevision={(r) => {
              setRevision(r)
              setDecodeError(undefined)
            }}
            raw={raw}
            onRaw={(r) => {
              setRaw(r)
              setDecodeError(undefined)
            }}
            onDecode={runDecode}
            decodeError={decodeError}
          />
          <div ref={resultRef} className="scroll-mt-20" aria-live="polite">
            {result ? (
              <Result {...result} />
            ) : looking ? (
              <div className="flex flex-col gap-5" aria-label="Loading transaction">
                <Skeleton className="h-40 w-full rounded-xl" />
                <div className="grid gap-5 lg:grid-cols-2">
                  <Skeleton className="h-72 rounded-xl" />
                  <Skeleton className="h-72 rounded-xl" />
                </div>
              </div>
            ) : (
              <Empty className="border border-dashed">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ShieldCheckIcon />
                  </EmptyMedia>
                  <EmptyTitle>Nothing inspected yet</EmptyTitle>
                  <EmptyDescription>
                    Pick an example or a bundled vector. The page holds no keys, never signs, and has no way to send a
                    transaction.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        </main>
      </div>
    </TooltipProvider>
  )
}
