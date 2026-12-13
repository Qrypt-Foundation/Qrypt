import { ExternalLinkIcon, GaugeIcon, HashIcon, ShieldCheckIcon, type LucideIcon } from "lucide-react"
import { motion } from "motion/react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { SectionHeading } from "@/components/landing/section"
import { VERIFY_BUDGET, links, proof } from "@/lib/site"

const BARS = [
  { label: "Qrypt's Falcon-512 VERIFY frame, onchain", gas: proof.falconGas, tone: "bg-success" },
  { label: "Daisugi public mempool VERIFY budget", gas: Number(VERIFY_BUDGET), tone: "bg-muted-foreground" },
  { label: "The same check with SHAKE256 hashing, about", gas: 600_000, tone: "bg-destructive" },
]

const RULES: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: GaugeIcon,
    title: "Public mempool",
    body: "No alt mempool, no sidecar, no staking. Daisugi's own mempool admits the transaction under its default 500k VERIFY budget.",
  },
  {
    icon: HashIcon,
    title: "Keccak hash-to-point",
    body: "The lattice math is Falcon-512. Hashing the message to a point uses keccak256 in counter mode, which the EVM has built in, instead of SHAKE256. So these aren't NIST FN-DSA signatures.",
  },
  {
    icon: ShieldCheckIcon,
    title: "Passes the validation rules",
    body: "The VERIFY frame reads only the account's own storage and calls an immutable verifier, so it clears the mempool's validation tracer.",
  },
]

export function Mempool() {
  const max = 600_000
  return (
    <section id="mempool" className="dark scroll-mt-16 bg-background bg-lattice py-20 text-foreground lg:py-28">
      <div className="mx-auto flex max-w-6xl flex-col gap-12 px-6">
        <SectionHeading
          eyebrow="Why it fits"
          title={<>Post-quantum, <em>in the public mempool.</em></>}
        >
          A by-the-book Falcon check runs over what a VERIFY frame may spend. Swapping the hash it uses for one the EVM has
          built in brings it under the limit, so the transaction goes through the same mempool as everyone else's.
        </SectionHeading>
        <div className="flex flex-col gap-6 rounded-2xl border bg-card p-6 lg:p-8">
          {BARS.map((b, i) => (
            <div key={b.label} className="flex flex-col gap-2">
              <div className="flex justify-between text-sm">
                <span>{b.label}</span>
                <span className="font-mono tabular-nums text-muted-foreground">{b.gas.toLocaleString()} gas</span>
              </div>
              <div className="h-2.5 rounded-full bg-muted">
                <motion.div
                  className={cn("h-full rounded-full", b.tone)}
                  initial={{ width: 0 }}
                  whileInView={{ width: `${(b.gas / max) * 100}%` }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.7, delay: i * 0.12 }}
                />
              </div>
            </div>
          ))}
        </div>
        <div className="grid gap-8 md:grid-cols-3">
          {RULES.map((r) => (
            <div key={r.title} className="flex flex-col gap-3">
              <r.icon className="size-5 text-success" />
              <h3 className="text-lg font-semibold tracking-tight">{r.title}</h3>
              <p className="text-sm text-muted-foreground">{r.body}</p>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" nativeButton={false} render={<a href={proof.explorer} target="_blank" rel="noreferrer" />}>
            The measured transaction, block {proof.block.toLocaleString()}
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
          <Button variant="ghost" nativeButton={false} render={<a href={links.contracts} target="_blank" rel="noreferrer" />}>
            The account and verifier source
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        </div>
      </div>
    </section>
  )
}
