import { ArrowUpRightIcon, BinaryIcon, FileCodeIcon, PackageIcon, PlugIcon, ServerIcon, WalletIcon, type LucideIcon } from "lucide-react"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Section, SectionHeading } from "@/components/landing/section"
import { links } from "@/lib/site"

const PIECES: { icon: LucideIcon; title: string; body: string; href: string }[] = [
  { icon: BinaryIcon, title: "Frame transaction inspector", body: "Decode Daisugi and Hegotá envelopes, or look up a Daisugi hash: payer, approvals, atomic batches, frame statuses and fees.", href: "/inspect" },
  { icon: WalletIcon, title: "QryptAccount.yul", body: "The account. Its VERIFY frame checks the Falcon signature and approves exactly the scope the frame allows.", href: links.contracts },
  { icon: FileCodeIcon, title: "QryptFalconVerifier.sol", body: "Falcon-512 verification on ZKNOX's NTT code, with a keccak hash-to-point. About 297k gas.", href: links.contracts },
  { icon: PackageIcon, title: "@qpay/frametx", body: "Encoder, decoder and signing helpers for Daisugi's frame transaction format.", href: links.frametx },
  { icon: ServerIcon, title: "Sponsor policy", body: "What the gas sponsor checks before it co-signs: the repay frame, the quote, the account code and its USDC.", href: links.sponsor },
  { icon: PlugIcon, title: "Connect: popup provider + extension", body: "An EIP-1193 provider that opens the approval page, and an MV3 extension announced through EIP-6963.", href: links.connect },
]

const SNIPPET = `// Falcon VERIFY, sponsor VERIFY, repay USDC, then any calls you like
const { tx } = buildWalletTx({ account, sponsor, usdc, nonce, ...fees, calls: [
  { to: token, data: transfer(recipient, amount), label: "Pay" },
  { to: dapp, data: swapCalldata, label: "Swap" },
]})
const ready = await signAndSponsor(tx, (digest) => falcon.sign(digest), askSponsor)
await sendFrameTx(rpc, ready) // eth_sendRawTransaction, type 0x06`

export function Builders() {
  return (
    <Section id="builders" className="border-t">
      <SectionHeading eyebrow="For builders" title={<>Built in the <em>open.</em></>}>
        Any wallet can adopt the same account, verifier and sponsor. Everything is MIT licensed.
      </SectionHeading>
      <div className="grid gap-6 lg:grid-cols-2">
        <ItemGroup className="min-w-0">
          {PIECES.map((p) => (
            <Item key={p.title} variant="outline" render={p.href.startsWith("/") ? <a href={p.href} /> : <a href={p.href} target="_blank" rel="noreferrer" />}>
              <ItemMedia variant="icon">
                <p.icon />
              </ItemMedia>
              <ItemContent>
                <ItemTitle className="font-mono">{p.title}</ItemTitle>
                <ItemDescription>{p.body}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <ArrowUpRightIcon className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
        <div className="dark flex min-w-0 flex-col gap-3 rounded-2xl border bg-background p-6 text-foreground">
          <span className="font-mono text-xs text-muted-foreground">wallet.ts</span>
          <pre className="overflow-x-auto font-mono text-[13px] leading-relaxed whitespace-pre text-foreground/90">{SNIPPET}</pre>
        </div>
      </div>
    </Section>
  )
}
