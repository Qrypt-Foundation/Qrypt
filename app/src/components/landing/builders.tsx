import { Fragment, type ReactNode } from "react"
import { ArrowRightIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { links } from "@/lib/site"
import { network, networkLabel } from "../../../../packages/protocol/src/networks"

const FIRST_PAYMENT = "0xbfb794336dc92c521ed221dc0a4ba984b47dd8b2ffe22abd1914193f647c0435"
const HEGOTA_FIRST = "0x418d3208675ca6dec56011bf4c0a9ba2d702c2ad57e969c0a1fd0ebf4d36edd3"
const HEGOTA_SPONSORED = "0x65970072eec57e54725e533bcbf1517cdaf0714cd29492673d8133c105f019dd"
const HEGOTA_LATER = "0xe54b3f4bdb931e4e5dc7258897db023cb633c0f423c8ea987fcca89f0bff4e7b"
const HEGOTA_ROLLBACK = "0x31ea15778617ae9c68b65172b2b2fa018ca01e3876f9d9f5627ed6ace2741859"
const HEGOTA_ROTATE = "0xcfda18ddca854fb1f28cb13b0170eaa7a27517098d29756532a2b8ce5acfccde"
const blob = (path: string) => `${links.repo}/blob/main/${path}`

type Panel = {
  id: string
  label: string
  body: string
  rows: readonly { k: string; v: ReactNode }[]
  link: { href: string; label: string }
}

function Block({ hash, n, network }: { hash: string; n: number; network?: "hegota" }) {
  return (
    <a href={`/inspect?${network ? `network=${network}&` : ""}tx=${hash}`} target="_blank" rel="noreferrer" className="underline decoration-border underline-offset-4 hover:decoration-foreground">
      block {n}
    </a>
  )
}

const PANELS = [
  {
    id: "signature",
    label: "Signature",
    body: `${networkLabel} checks a leanSPHINCS proof before the account approves a transfer. The private key stays in a local vault.`,
    rows: [
      { k: "Signature", v: "5,646 bytes" },
      { k: "Public key", v: "36 bytes" },
      { k: "Signatures per key", v: "340,000 (standard)" },
      { k: "Hash", v: "SHAKE256" },
    ],
    link: { href: blob("packages/lean/hegota/scheme.ts"), label: "Read the signer" },
  },
  {
    id: "transaction",
    label: "Transaction",
    body: "Every payment is one EIP-8141 frame transaction. A proof frame carries the signature, your account approves in a VERIFY frame, then each call runs in its own frame. A sponsor can pay the gas and take test USDC back in the same transaction, so a new account needs no ETH. Swaps run as one atomic batch.",
    rows: [
      { k: "Sponsored first payment", v: <>1,440,384 gas, <Block hash={HEGOTA_SPONSORED} n={3339} network="hegota" /></> },
      { k: "Later payments", v: <>408,352 gas, <Block hash={HEGOTA_LATER} n={3346} network="hegota" /></> },
      { k: "Swap past its limit", v: <>Undone whole, <Block hash={HEGOTA_ROLLBACK} n={3343} network="hegota" /></> },
      { k: "Chain ID", v: String(network.chainId) },
    ],
    link: { href: `/inspect?network=hegota&tx=${HEGOTA_SPONSORED}`, label: "Inspect a sponsored payment" },
  },
  {
    id: "recovery",
    label: "Recovery",
    body: "Your key is encrypted on your device and unlocks with a password or passkey. You can also keep a copy encrypted under your passkey, or rotate to a new key without changing your address.",
    rows: [
      { k: "Unlock", v: "Password or passkey" },
      { k: "Backup", v: "Encrypted file" },
      { k: "Cloud recovery", v: "Passkey encrypted" },
      { k: "Key rotation", v: <>Same address, <Block hash={HEGOTA_ROTATE} n={3345} network="hegota" /></> },
    ],
    link: { href: blob("docs/research/hegota-transition.md#wallet-and-trust-boundaries"), label: "Wallet notes" },
  },
  {
    id: "next",
    label: "What's next",
    body: "Hegotá devnet-1 is planned next, and core devs are weighing larger leanSPHINCS parameters. Qrypt pins the chain ID, genesis and signature format, so a new network gets a fresh profile. Daisugi retired on 14 December 2026, and its results are archived.",
    rows: [
      { k: "Native verification", v: "21,300 gas incl. access" },
      { k: "First Hegotá payment", v: <>699,766 gas, <Block hash={HEGOTA_FIRST} n={3124} network="hegota" /></> },
      { k: "Proposed parameters", v: "160-bit, ~6.7 KB signatures" },
      { k: "Daisugi first payment", v: <>371,698 gas, <Block hash={FIRST_PAYMENT} n={180308} /></> },
    ],
    link: { href: blob("docs/research/hegota-transition.md"), label: "Transition notes" },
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
