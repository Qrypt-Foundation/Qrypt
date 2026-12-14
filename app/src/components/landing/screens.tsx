import type { ComponentType, ReactNode } from "react"
import { ArrowDownIcon, ArrowLeftRightIcon, ArrowUpIcon, CheckIcon, DeleteIcon, ScanLineIcon } from "lucide-react"
import { LogoMark } from "@/components/brand/logo"
import { Separator } from "@/components/ui/separator"
import { cn } from "@/lib/utils"

export type ScreenId = "home" | "unlock" | "send" | "swap" | "receive" | "recover"

/** Token brand colours are the one place the landing uses raw colour. */
const ETH_GLYPH = (
  <svg viewBox="0 0 32 32" className="size-[1.4em]" fill="currentColor">
    <path d="M16 3 8.5 15.6 16 20l7.5-4.4z" />
    <path d="m16 21.5-7.5-4.4L16 29l7.5-11.9z" opacity=".75" />
  </svg>
)
const TOKENS = {
  ETH: { color: "#627EEA", glyph: ETH_GLYPH },
  USDC: { color: "#2775CA", glyph: "$" },
  tEUR: { color: "#1B9E77", glyph: "€" },
} as const satisfies Record<string, { color: string; glyph: ReactNode }>

const ASSETS = [
  { name: "Ether", token: "ETH", amount: "5.999" },
  { name: "USDC", token: "USDC", amount: "100.00" },
  { name: "tEUR", token: "tEUR", amount: "25.00" },
] as const

const ACTIONS = [
  { label: "Receive", Icon: ArrowDownIcon },
  { label: "Send", Icon: ArrowUpIcon },
  { label: "Swap", Icon: ArrowLeftRightIcon },
  { label: "Scan", Icon: ScanLineIcon },
]

const PAD_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"]

const QR_SIZE = 25
const QR_PATH = qrPath()

/** A decorative QR-like grid: noise from a fixed LCG plus the three finder squares. */
function qrPath() {
  const finder = (r: number, c: number) => r < 7 && c < 7 && (r === 0 || r === 6 || c === 0 || c === 6 || (r > 1 && r < 5 && c > 1 && c < 5))
  let seed = 21
  let d = ""
  for (let r = 0; r < QR_SIZE; r++) {
    for (let c = 0; c < QR_SIZE; c++) {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      const inFinder = (r < 8 && c < 8) || (r < 8 && c > 16) || (r > 16 && c < 8)
      const filled = inFinder ? finder(r, c) || finder(r, QR_SIZE - 1 - c) || finder(QR_SIZE - 1 - r, c) : (seed >> 16) & 1
      if (filled) d += `M${c} ${r}h1v1h-1z`
    }
  }
  return d
}

function Bar({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("mt-auto rounded-[1.4em] bg-primary py-[1.2em] text-center text-[1.3em] font-semibold text-primary-foreground", className)}>
      {children}
    </div>
  )
}

function Label({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn("text-[1.1em] text-muted-foreground", className)}>{children}</p>
}

function TokenDot({ token }: { token: keyof typeof TOKENS }) {
  return (
    <span
      aria-hidden
      className="grid size-[2.4em] place-items-center rounded-full text-white"
      style={{ background: TOKENS[token].color }}
    >
      <span className="text-[1.15em] leading-none font-semibold">{TOKENS[token].glyph}</span>
    </span>
  )
}

function Home() {
  return (
    <>
      <Label>Account 1</Label>
      <p className="mt-[0.4em] text-[3.2em] leading-none font-bold tracking-[-0.04em]">5.999 ETH</p>
      <Label className="mt-[0.5em]">+ 100 USDC · 25 tEUR</Label>
      <div className="my-[1.6em] grid grid-cols-4 gap-[0.6em]">
        {ACTIONS.map(({ label, Icon }) => (
          <div key={label} className="flex flex-col items-center gap-[0.5em] rounded-[1.4em] bg-background py-[0.9em] text-[0.95em] font-medium">
            <span className="grid size-[2.5em] place-items-center rounded-full bg-primary text-primary-foreground">
              <Icon className="size-[1.3em]" />
            </span>
            {label}
          </div>
        ))}
      </div>
      {ASSETS.map(({ name, token, amount }) => (
        <div key={name} className="flex flex-col">
          <Separator />
          <div className="flex items-center justify-between py-[1em] text-[1.3em]">
            <span className="flex items-center gap-[0.7em]">
              <TokenDot token={token} />
              {name}
            </span>
            <b className="tabular-nums">{amount}</b>
          </div>
        </div>
      ))}
    </>
  )
}

function Unlock() {
  return (
    <div className="dark absolute inset-0 flex flex-col items-center justify-center gap-[1.6em] bg-background text-foreground">
      <span className="grid size-[10em] place-items-center rounded-full ring-1 ring-border">
        <LogoMark className="size-[5.6em]" />
      </span>
      <p className="text-[1.5em] font-medium">Face ID</p>
    </div>
  )
}

function Send() {
  return (
    <>
      <Label className="text-center">Send to 0x8c2d…a1f4</Label>
      <p className="mt-[1.4em] text-center text-[4.4em] leading-none font-bold tracking-[-0.04em]">0.25 ETH</p>
      <Label className="mt-[0.5em] text-center">Balance 5.999 ETH</Label>
      <div className="mt-auto grid grid-cols-3 gap-[0.2em] text-center text-[1.8em] font-medium">
        {PAD_KEYS.map((key) => (
          <div key={key} className="grid h-[1.9em] place-items-center">
            {key === "back" ? <DeleteIcon className="size-[0.9em]" /> : key}
          </div>
        ))}
      </div>
      <Bar className="mt-[0.8em]">Send</Bar>
    </>
  )
}

function SwapBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-[1em] rounded-[1.6em] border p-[1.2em]">
      <Label>{label}</Label>
      <p className="mt-[0.2em] text-[2.3em] leading-tight font-bold tracking-[-0.03em]">{value}</p>
    </div>
  )
}

function Swap() {
  return (
    <>
      <Label>Swap</Label>
      <SwapBox label="You pay" value="100 USDC" />
      <SwapBox label="You get at least" value="0.0331 ETH" />
      <div className="mt-[1em] flex items-center gap-[0.8em] rounded-[1em] bg-success/12 px-[1em] py-[0.9em] text-[1.15em] text-success">
        <CheckIcon className="size-[1.2em] shrink-0" />
        All or nothing. If the price slips, nothing moves.
      </div>
      <Bar>Swap</Bar>
    </>
  )
}

function Receive() {
  return (
    <>
      <Label className="text-center">Receive</Label>
      <svg viewBox={`0 0 ${QR_SIZE} ${QR_SIZE}`} shapeRendering="crispEdges" aria-hidden className="mx-auto my-[1.8em] size-[16em] fill-foreground">
        <path d={QR_PATH} />
      </svg>
      <Label className="text-center font-mono">0x4b1e…9a07</Label>
      <Bar>Share</Bar>
    </>
  )
}

function Recover() {
  return (
    <>
      <div className="flex flex-1 flex-col items-center justify-center gap-[1em] text-center">
        <span className="grid size-[8.4em] place-items-center rounded-full bg-success/12 text-success">
          <CheckIcon className="size-[3.6em]" />
        </span>
        <b className="text-[1.7em]">Wallet recovered</b>
        <Label>Same address. Same balance.</Label>
      </div>
      <Bar className="mt-0">Open wallet</Bar>
    </>
  )
}

export const SCREENS: Record<ScreenId, ComponentType> = {
  home: Home,
  unlock: Unlock,
  send: Send,
  swap: Swap,
  receive: Receive,
  recover: Recover,
}

/** What the illustration shows, for the phone's accessible name. */
export const SCREEN_LABELS: Record<ScreenId, string> = {
  home: "Qrypt wallet home screen with a balance of 5.999 ETH",
  unlock: "Qrypt unlocking with Face ID",
  send: "Qrypt send screen with 0.25 ETH ready to send",
  swap: "Qrypt swap screen: 100 USDC for at least 0.0331 ETH",
  receive: "Qrypt receive screen showing a QR code",
  recover: "Qrypt wallet recovered on a new device",
}
