import { useEffect, useMemo, useState } from "react"
import { DropletIcon, PenLineIcon, PlugIcon, SendIcon, WalletIcon } from "lucide-react"
import {
  encodeFunctionData,
  formatEther,
  erc20Abi,
  hashMessage,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
} from "viem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import {
  createQryptPopupProvider,
  type Eip1193Provider,
} from "@/lib/connect/popup-provider"
import { CHAIN_ID_HEX } from "@/lib/connect/protocol"
import { usdc } from "@/lib/hegota/assets"
import { endpoint as NODE_RPC } from "@/lib/hegota/rpc"
import { networkLabel } from "../../../packages/protocol/src/networks"

/** The demo dapp's tip jar: nobody holds this address's key, so the test USDC is simply spent. */
const TIP_JAR: Address = "0x000000000000000000000000000000000000dEaD"
const TIP = 10_000n // 0.01 test USDC
interface Wallet {
  id: string
  name: string
  icon?: string
  provider: Eip1193Provider
}

interface Eip6963Detail {
  info: { uuid: string; name: string; icon: string; rdns: string }
  provider: Eip1193Provider
}

/** EIP-6963: wallets announce themselves, so the dapp can list every installed one instead of fighting over window.ethereum. */
function useAnnouncedWallets(): Wallet[] {
  const [wallets, setWallets] = useState<Wallet[]>([])
  useEffect(() => {
    const onAnnounce = (event: Event) => {
      const { info, provider } = (event as CustomEvent<Eip6963Detail>).detail
      setWallets((prev) =>
        prev.some((w) => w.id === info.uuid)
          ? prev
          : [
              ...prev,
              { id: info.uuid, name: info.name, icon: info.icon, provider },
            ]
      )
    }
    window.addEventListener("eip6963:announceProvider", onAnnounce)
    window.dispatchEvent(new Event("eip6963:requestProvider"))
    return () =>
      window.removeEventListener("eip6963:announceProvider", onAnnounce)
  }, [])
  return wallets
}

interface LogLine {
  method: string
  outcome: string
  ok: boolean
}

export default function DappPage() {
  const announced = useAnnouncedWallets()
  const popup = useMemo<Wallet>(
    () => ({
      id: "qrypt-popup",
      name: "Qrypt (popup, nothing to install)",
      provider: createQryptPopupProvider({
        walletUrl: window.location.origin,
        rpcUrl: NODE_RPC,
      }),
    }),
    []
  )
  const wallets = [...announced, popup]
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [address, setAddress] = useState<Address | null>(null)
  const [busy, setBusy] = useState<"connect" | "sign" | "tip" | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [log, setLog] = useState<LogLine[]>([])
  const [verdict, setVerdict] = useState<string | null>(null)
  const [tipped, setTipped] = useState<string | null>(null)

  const call = async (w: Wallet, method: string, params: unknown[] = []) => {
    try {
      const result = await w.provider.request({ method, params })
      const shown =
        typeof result === "string" && result.length > 26
          ? `${result.slice(0, 26)}…`
          : JSON.stringify(result)
      setLog((l) => [{ method, outcome: shown, ok: true }, ...l])
      return result
    } catch (e) {
      const err = e as { code?: number; message?: string }
      setLog((l) => [
        { method, outcome: `${err.code ?? ""} ${err.message ?? e}`, ok: false },
        ...l,
      ])
      throw e
    }
  }

  const connect = async (w: Wallet) => {
    setBusy("connect")
    try {
      const [a] = (await call(w, "eth_requestAccounts")) as Address[]
      const id = await call(w, "eth_chainId")
      if (id !== CHAIN_ID_HEX) throw Error(`Select ${networkLabel}.`)
      const funds = await call(w, "eth_getBalance", [a, "latest"])
      setBalance(BigInt(funds as string))
      setWallet(w)
      setAddress(a)
    } catch (e) {
      setLog((l) => [
        { method: "Connect", outcome: String(e), ok: false },
        ...l,
      ])
    } finally {
      setBusy(null)
    }
  }

  /** personal_sign, then the dapp's own ERC-1271 check against the account contract. */
  const sign = async (w: Wallet, a: Address) => {
    setBusy("sign")
    setVerdict(null)
    try {
      const message =
        "Sign in to the Hegotá balance reader at " + new Date().toISOString()
      const signature = (await call(w, "personal_sign", [
        stringToHex(message),
        a,
      ])) as Hex
      const data = encodeFunctionData({
        abi: parseAbi([
          "function isValidSignature(bytes32,bytes) view returns (bytes4)",
        ]),
        functionName: "isValidSignature",
        args: [hashMessage(message), signature],
      })
      const result = (await call(w, "eth_call", [
        { to: a, data },
        "latest",
      ])) as Hex
      setVerdict(
        result.slice(0, 10) === "0x1626ba7e"
          ? "The account accepted the signature (ERC-1271)."
          : "The account rejected the signature."
      )
    } catch (e) {
      setVerdict("Signing failed. " + ((e as Error).message ?? ""))
    } finally {
      setBusy(null)
    }
  }

  /** eth_sendTransaction: a small test USDC transfer, then the dapp waits for its receipt like any dapp would. */
  const tip = async (w: Wallet, a: Address) => {
    setBusy("tip")
    setTipped(null)
    try {
      const hash = (await call(w, "eth_sendTransaction", [
        {
          from: a,
          to: usdc.address,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "transfer",
            args: [TIP_JAR, TIP],
          }),
        },
      ])) as Hex
      for (let i = 0; i < 90; i++) {
        const receipt = (await w.provider.request({
          method: "eth_getTransactionReceipt",
          params: [hash],
        })) as { status: Hex; blockNumber: Hex; frameReceipts?: { status: Hex }[] } | null
        // A node may leave the frames out, and the status it adds is not reliable. Ask again.
        const frames = receipt?.frameReceipts
        if (receipt && frames?.length) {
          setTipped(
            frames.every((f) => f.status === "0x1")
              ? `Tip included in block ${BigInt(receipt.blockNumber)}.`
              : "The tip transaction failed."
          )
          return
        }
        await new Promise((r) => setTimeout(r, 2000))
      }
      setTipped("Still waiting for the tip to be included.")
    } catch (e) {
      setTipped("Tip failed. " + ((e as Error).message ?? ""))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="min-h-svh bg-muted/40">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-6">
          <span className="flex items-center gap-2 font-semibold">
            <DropletIcon className="size-5" />
            Hegotá balance reader
          </span>
          <Badge variant="outline">Demo third-party dapp</Badge>
        </div>
      </header>
      <main className="mx-auto grid max-w-4xl gap-6 px-6 py-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Wallet</CardTitle>
              <CardDescription>
                {address
                  ? `Connected through ${wallet?.name}`
                  : "Pick a wallet. Installed ones announce themselves through EIP-6963."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {address ? (
                <div className="flex flex-col gap-1">
                  <span className="font-mono text-sm">{address}</span>
                  <span className="text-sm text-muted-foreground">
                    Hegotá test ETH ·{" "}
                    {balance !== null ? formatEther(balance) : "…"}
                  </span>
                  <Button
                    className="mt-3 self-start"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null || !wallet}
                    onClick={() => wallet && void sign(wallet, address)}
                  >
                    {busy === "sign" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <PenLineIcon data-icon="inline-start" />
                    )}
                    Sign a message
                  </Button>
                  {verdict && (
                    <p role="status" className="text-sm">
                      {verdict}
                    </p>
                  )}
                  <Button
                    className="self-start"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null || !wallet}
                    onClick={() => wallet && void tip(wallet, address)}
                  >
                    {busy === "tip" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <SendIcon data-icon="inline-start" />
                    )}
                    Tip 0.01 test USDC
                  </Button>
                  {tipped && (
                    <p role="status" className="text-sm">
                      {tipped}
                    </p>
                  )}
                </div>
              ) : (
                <ItemGroup>
                  {wallets.map((w) => (
                    <Item key={w.id} variant="outline" size="sm">
                      <ItemMedia>
                        {w.icon ? (
                          <img src={w.icon} alt="" className="size-6" />
                        ) : (
                          <WalletIcon />
                        )}
                      </ItemMedia>
                      <ItemContent>
                        <ItemTitle>{w.name}</ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <Button
                          size="sm"
                          disabled={busy !== null}
                          onClick={() => connect(w)}
                        >
                          {busy === "connect" ? (
                            <Spinner data-icon="inline-start" />
                          ) : (
                            <PlugIcon data-icon="inline-start" />
                          )}
                          Connect
                        </Button>
                      </ItemActions>
                    </Item>
                  ))}
                </ItemGroup>
              )}
            </CardContent>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>EIP-1193 calls</CardTitle>
            <CardDescription>
              Everything this dapp asked the wallet, newest first.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {log.length === 0 ? (
              <Empty className="border border-dashed">
                <EmptyHeader>
                  <EmptyTitle>No calls yet</EmptyTitle>
                  <EmptyDescription>
                    Connect a wallet to start.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ItemGroup className="gap-2">
                {log.map((l, i) => (
                  <Item key={i} size="xs" variant="muted">
                    <ItemContent>
                      <ItemTitle className="font-mono">{l.method}</ItemTitle>
                      <ItemDescription className="font-mono text-xs break-all">
                        {l.outcome}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Badge variant={l.ok ? "success" : "destructive"}>
                        {l.ok ? "ok" : "error"}
                      </Badge>
                    </ItemActions>
                  </Item>
                ))}
              </ItemGroup>
            )}
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
