import { Fragment, type ReactNode } from "react"
import { ArrowRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { explorerTx, links } from "@/lib/site"

const FIRST_PAYMENT = "0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435"
const EXPIRED_SWAP = "0xcefd2a1c29c3525673d273a89c10a237268e182062d0ef5c8a796cdc376a3050"
const blob = (path: string) => `${links.repo}/blob/main/${path}`

type Panel = {
  id: string
  label: string
  body: string
  rows: readonly { k: string; v: ReactNode }[]
  link: { href: string; label: string }
}

function Block({ hash, n }: { hash: string; n: number }) {
  return (
    <a href={explorerTx(hash)} target="_blank" rel="noreferrer" className="underline decoration-border underline-offset-4 hover:decoration-foreground">
      block {n}
    </a>
  )
}

const PANELS = [
  {
    id: "signature",
    label: "Signature",
    body: "leanSPHINCS is a hash-based signature specified in Ethereum's EthLib. Its security rests on hash functions, not on the elliptic-curve math a quantum computer would break. Qrypt signs in your browser and your account contract verifies onchain.",
    rows: [
      { k: "Signature", v: "7,740 bytes" },
      { k: "Public key", v: "32 bytes" },
      { k: "Signatures per key", v: <>2<sup>30</sup></> },
      { k: "Hash", v: "Keccak-256" },
    ],
    link: { href: blob("packages/lean/leansphincs.ts"), label: "Read the signer" },
  },
  {
    id: "transaction",
    label: "Transaction",
    body: "Every payment is one EIP-8141 frame transaction. Your account checks its own signature in a VERIFY frame, then your calls run. A swap's calls run as one atomic batch: all of them, or none.",
    rows: [
      { k: "Frames in a payment", v: "2 (3 the first time)" },
      { k: "Activation and first payment", v: <>371,698 gas, <Block hash={FIRST_PAYMENT} n={180308} /></> },
      { k: "Expired swap", v: <>Reverted whole, <Block hash={EXPIRED_SWAP} n={180370} /></> },
      { k: "Chain ID", v: "701563864" },
    ],
    link: { href: `/inspect?tx=${FIRST_PAYMENT}`, label: "Inspect a transaction" },
  },
  {
    id: "recovery",
    label: "Recovery",
    body: "Your key is encrypted on your device and unlocks with a password or passkey. Keep an encrypted backup file and, if you like, passkey recovery, which stores only ciphertext. Rotate your key with a transaction signed by the current one. Your address doesn't change.",
    rows: [
      { k: "Unlock", v: "Password or passkey" },
      { k: "Backup", v: "Encrypted file" },
      { k: "Cloud recovery", v: "Opt-in passkey" },
      { k: "Key rotation", v: "Same address" },
    ],
    link: { href: blob("docs/research/phase-2.md"), label: "Phase 2 notes" },
  },
  {
    id: "next",
    label: "What's next",
    body: "Ethereum's Hegotá upgrade replaces Daisugi's signature list with proof frames and verifies leanSPHINCS natively. Qrypt already builds and checks those proofs offline against the reference client. Live signing waits for a public Hegotá network.",
    rows: [
      { k: "Native verification", v: "21,200 gas" },
      { k: "Hegotá signature", v: "5,646 bytes" },
      { k: "Status", v: "Offline tests pass" },
      { k: "Existing wallets", v: "Keep their scheme" },
    ],
    link: { href: blob("docs/research/ethereum-upgrades.md"), label: "Ethereum upgrade notes" },
  },
] as const satisfies readonly Panel[]

export function Builders() {
  return (
    <section id="builders" className="scroll-mt-14 py-24">
      <div className="mx-auto flex max-w-5xl flex-col gap-10 px-6">
        <div className="flex flex-col gap-3">
          <h2 className="text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance lg:text-5xl">For builders.</h2>
          <p className="text-lg text-pretty text-muted-foreground">How Qrypt works, in four parts.</p>
        </div>
        <Tabs defaultValue={PANELS[0].id} className="gap-8">
          <TabsList className="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto sm:inline-flex sm:w-fit sm:group-data-horizontal/tabs:h-8">
            {PANELS.map((p) => (
              <TabsTrigger key={p.id} value={p.id} className="h-8 sm:h-[calc(100%-1px)] sm:px-3">
                {p.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {PANELS.map((p) => (
            <TabsContent key={p.id} value={p.id} keepMounted className="grid gap-8 text-base md:grid-cols-[1.1fr_1fr] md:gap-12">
              <div className="flex flex-col items-start gap-5">
                <h3 className="sr-only text-xl font-semibold tracking-tight [html:not(.js)_&]:not-sr-only">{p.label}</h3>
                <p className="text-lg leading-relaxed text-pretty">{p.body}</p>
                <Button
                  variant="outline"
                  nativeButton={false}
                  render={<a href={p.link.href} {...(p.link.href.startsWith("http") && { target: "_blank", rel: "noreferrer" })} />}
                >
                  {p.link.label}
                  <ArrowRightIcon data-icon="inline-end" />
                </Button>
              </div>
              <dl className="flex flex-col text-sm">
                {p.rows.map((r, i) => (
                  <Fragment key={r.k}>
                    {i > 0 && <Separator />}
                    <div className="flex items-baseline justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">{r.k}</dt>
                      <dd className="text-right font-medium">{r.v}</dd>
                    </div>
                  </Fragment>
                ))}
              </dl>
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </section>
  )
}
