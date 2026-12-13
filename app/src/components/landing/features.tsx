import {
  ArrowLeftRightIcon,
  BadgeCheckIcon,
  CoinsIcon,
  DownloadIcon,
  ExternalLinkIcon,
  PlugIcon,
  RefreshCwIcon,
  RepeatIcon,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Section, SectionHeading } from "@/components/landing/section"

const FEATURES: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: ArrowLeftRightIcon, title: "Send and receive anything", body: "USDC, ETH and any ERC-20 you add. Receive with a QR code; history is read from the chain, so it follows you." },
  { icon: CoinsIcon, title: "Gas in USDC, always", body: "Every transaction repays its gas in USDC inside the same frame transaction. You never need to hold ETH." },
  { icon: PlugIcon, title: "A real browser wallet", body: "The Qrypt extension is a full wallet in your toolbar, with a fullscreen dashboard and a password-locked key (Touch ID where the browser supports it). Dapps find it through EIP-6963." },
  { icon: BadgeCheckIcon, title: "Sign in with Qrypt", body: "Messages and typed data are signed with Falcon-512. Dapps check them onchain through the account's ERC-1271." },
  { icon: RepeatIcon, title: "Swap on Uniswap v4", body: "USDC, tEUR and ETH through Uniswap v4 pools. Approve, Permit2 and the swap run as one atomic batch, so a price that moves past your minimum undoes all of it." },
  { icon: RefreshCwIcon, title: "Back up, recover, rotate", body: "A password-encrypted key file, Face ID recovery where the browser supports it, and key rotation with a transaction the old key signs." },
]

export function Features() {
  return (
    <Section id="wallet" className="border-t">
      <SectionHeading eyebrow="Falcon demo" title={<>Explore <em>sponsored payments.</em></>}>
        The Falcon demo includes payment links and custom tokens. The default leanSPHINCS wallet supports ETH, USDC and tEUR, swaps, app approvals and optional passkey recovery.
      </SectionHeading>
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map((f) => (
          <Card key={f.title}>
            <CardHeader>
              <f.icon className="size-5" />
              <CardTitle>{f.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-muted-foreground">{f.body}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button nativeButton={false} render={<a href="/app?profile=falcon" />}>Open Falcon demo</Button>
        <Button nativeButton={false} render={<a href="/dapp" />}>
          Try a dapp with Qrypt
          <ExternalLinkIcon data-icon="inline-end" />
        </Button>
        <Button variant="outline" nativeButton={false} render={<a href="/qrypt-extension.zip" download />}>
          <DownloadIcon data-icon="inline-start" />
          Chrome extension
        </Button>
        <span className="text-sm text-muted-foreground">
          Unzip, open chrome://extensions, turn on Developer mode, then "Load unpacked". No extension? Dapps can still reach
          the web wallet through a popup.
        </span>
      </div>
    </Section>
  )
}
