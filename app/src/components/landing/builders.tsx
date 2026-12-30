import { Fragment, type ReactNode } from "react"
import { ArrowRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { links } from "@/lib/site"
import { network, networkLabel } from "../../../../packages/protocol/src/networks"

const FIRST_PAYMENT = "0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435"
/** On devnet-1. Another network has other blocks, so it shows none until its own is put here. */
const DEVNET1_PAYMENT = "0x330421a75a3c85adf457ae196f5f0e967029509b807190e85a1995728bc28cab"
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
    <a href={`/inspect?tx=${hash}`} target="_blank" rel="noreferrer" className="underline decoration-border underline-offset-4 hover:decoration-foreground">
      block {n}
    </a>
  )
}

const gas = (n: number) => n.toLocaleString("en-US")

const PANELS = [
  {
    id: "signature",
    label: "Signature",
    body: `${networkLabel} checks a leanSPHINCS proof of the transaction's 40-byte signing hash before your account approves it. The private key stays in a local vault.`,
    rows: [
      { k: "Signature", v: "6,772 bytes" },
      { k: "Public key", v: "40 bytes" },
      { k: "Signatures per key", v: "130,687 (standard)" },
      { k: "Hash", v: "SHAKE256" },
    ],
    link: { href: blob("packages/lean/hegota/scheme.ts"), label: "Read the signer" },
  },
  {
    id: "transaction",
    label: "Transaction",
    body: "Every payment is one EIP-8141 frame transaction. A proof frame carries the signature, your account approves in a VERIFY frame, then each call runs in its own frame. If your account is short of test ETH, the gas station tops it up and the same transaction repays it in test USDC, so a new account needs no ETH. Swaps run as one atomic batch.",
    rows: [
      {
        k: "USDC payment",
        v: network.name === "devnet-1" ? <>{gas(__MEASURED__.paymentGas)} gas, <Block hash={DEVNET1_PAYMENT} n={8265} /></> : `${gas(__MEASURED__.paymentGas)} gas`,
      },
      { k: "Validation prefix", v: `${gas(__MEASURED__.prefixGas)} of 100,000 gas` },
      { k: "Fee, with no ETH", v: `about ${__MEASURED__.repayUsdc.toFixed(2)} test USDC` },
      { k: "Chain ID", v: String(network.chainId) },
    ],
    link: { href: "/inspect", label: "Open the inspector" },
  },
  {
    id: "recovery",
    label: "Recovery",
    body: "Every key comes from your 24-word recovery phrase, which you confirm before the wallet opens. Your device unlocks with a password or passkey, a passkey can keep an encrypted copy of the phrase, and rotating to the next key keeps your address.",
    rows: [
      { k: "Root", v: "24-word recovery phrase" },
      { k: "Unlock", v: "Password or passkey" },
      { k: "Cloud recovery", v: "Passkey encrypted" },
      { k: "Key rotation", v: `Same address, ${gas(__MEASURED__.rotationGas)} gas` },
    ],
    link: { href: blob("docs/adr/0002-recovery-phrase-is-the-root.md"), label: "Why the phrase is the root" },
  },
  {
    id: "next",
    label: "What's next",
    body: `Qrypt runs its own account on ${networkLabel} until the protocol's default account supports ERC-1271 app signatures. Qrypt pins the chain ID, genesis and signature format, so a new network gets a fresh start. Daisugi retired on 14 December 2026, and its results are archived.`,
    rows: [
      { k: "Native verification", v: "23,600 gas incl. access" },
      { k: "Signing hash", v: "40 bytes" },
      { k: "Status", v: "Developer preview" },
      { k: "Daisugi first payment", v: <>371,698 gas, <Block hash={FIRST_PAYMENT} n={180308} /></> },
    ],
    link: { href: blob("docs/adr/0003-custom-account-v3-until-default-account-has-erc-1271.md"), label: "Why a custom account" },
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
