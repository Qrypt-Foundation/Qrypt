import { CheckIcon, CircleDashedIcon } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Item, ItemContent, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Section, SectionHeading } from "@/components/landing/section"

const REAL = [
  "Every payment runs on Daisugi, a public EIP-8141 devnet, and lands in a block you can inspect",
  "Wallet keys are generated in your browser",
  "Sponsor and mempool answers, frame gas and balances in the app are live responses, not mocks",
  "Key backups are encrypted in the browser, and restoring checks the key against the account onchain",
  "In the extension, the key is encrypted at rest with your password and the wallet locks itself after 15 idle minutes",
  "The leanSPHINCS account relies on a pinned third-party verifier contract",
]

const NOT_YET = [
  "Devnet only. Use disposable test ETH and test USDC. The account code and signers are experimental and unaudited.",
  "The Falcon verifier is experimental and unaudited, and its keccak hashing means signatures aren't NIST FN-DSA compatible",
  "Self-paid transfers use the public RPC. Sponsored payments and optional passkey recovery depend on Qrypt services.",
  "Lose both the browser and the backup file and the account is gone: there are no guardians or social recovery yet",
  "Passkey unlock requires WebAuthn PRF. The leanSPHINCS wallet needs a separate encrypted file for recovery.",
  "The extension isn't in the Chrome Web Store; you load it unpacked",
  "The sponsor charges the maximum fee and doesn't refund unused gas yet",
]

export function Security() {
  return (
    <Section id="security">
      <SectionHeading eyebrow="Security" title={<>What's real, <em>and what isn't yet.</em></>}>
        A payments product earns trust by being precise about its limits. Here is ours.
      </SectionHeading>
      <div className="grid gap-6 md:grid-cols-2">
        <List title="Real today" items={REAL} done />
        <List title="Not yet" items={NOT_YET} />
      </div>
    </Section>
  )
}

function List({ title, items, done }: { title: string; items: string[]; done?: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ItemGroup className="gap-1">
          {items.map((t) => (
            <Item key={t} size="xs">
              <ItemMedia variant="icon">{done ? <CheckIcon className="text-success" /> : <CircleDashedIcon className="text-muted-foreground" />}</ItemMedia>
              <ItemContent>
                <ItemTitle className="font-normal text-pretty">{t}</ItemTitle>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      </CardContent>
    </Card>
  )
}
