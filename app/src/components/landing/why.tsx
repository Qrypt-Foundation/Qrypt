import { AtomIcon, CoinsIcon, WaypointsIcon, type LucideIcon } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"
import { Section, SectionHeading } from "@/components/landing/section"

const POINTS: { icon: LucideIcon; today: string; title: string; answer: string }[] = [
  {
    icon: CoinsIcon,
    today: "A deployed account can miss the faucet",
    title: "Fund before activation",
    answer: "Claim test ETH while your address has no code. Your first payment deploys the account.",
  },
  {
    icon: AtomIcon,
    today: "ECDSA keys fall to a large quantum computer",
    title: "A post-quantum signature",
    answer: "Your browser signs with leanSPHINCS and checks the signature locally before sending it to Daisugi.",
  },
  {
    icon: WaypointsIcon,
    today: "Smart wallets lean on bundlers and relayers",
    title: "One native transaction",
    answer: "An EIP-8141 frame transaction carries the signature check, the gas payment and the transfer. The account pays its own gas in test ETH.",
  },
]

export function Why() {
  return (
    <Section id="why">
      <SectionHeading eyebrow="Why Qrypt" title={<>Your <em>first payment.</em></>}>
        Save and verify your encrypted backup before funding. You can change your signing key later and keep the same address.
      </SectionHeading>
      <div className="grid gap-6 md:grid-cols-3">
        {POINTS.map((p) => (
          <Card key={p.title}>
            <CardHeader>
              <CardDescription className="line-through decoration-muted-foreground/50">{p.today}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Separator />
              <div className="flex items-center gap-2">
                <p.icon className="size-5" />
                <CardTitle>{p.title}</CardTitle>
              </div>
              <p className="text-sm text-muted-foreground">{p.answer}</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </Section>
  )
}
