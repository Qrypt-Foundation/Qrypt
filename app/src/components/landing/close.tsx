import { ArrowRightIcon } from "lucide-react"
import { Wordmark } from "@/components/brand/logo"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { links } from "@/lib/site"

const FOOTER_LINKS = [
  { href: "/inspect", label: "Inspector" },
  { href: "/app?profile=daisugi", label: "Daisugi backups" },
  { href: links.faucet, label: "Hegotá faucet", external: true },
  { href: links.repo, label: "GitHub" },
  { href: links.telegram, label: "Telegram", external: true },
  { href: "https://x.com/Qryptdotmoney", label: "Watch Before Q-Day", external: true },
]

export function Close() {
  return (
    <section className="dark bg-background text-foreground">
      <div className="mx-auto flex max-w-6xl flex-col items-center gap-6 px-6 pt-24 pb-6 text-center">
        <h2 className="text-5xl leading-[1.02] font-semibold tracking-[-0.04em] text-balance lg:text-6xl">Try Qrypt today.</h2>
        <Button size="lg" className="h-11 px-5 text-base" nativeButton={false} render={<a href="/app" />}>
          Create a wallet
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <Separator className="mt-16" />
        <footer className="flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-muted-foreground">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <Wordmark className="text-foreground" />
            <span>Started at ETHGlobal Mumbai 2026 · MIT</span>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-1">
            {FOOTER_LINKS.map(({ href, label, external }) => (
              <Button
                key={label}
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<a href={href} {...(external && { target: "_blank", rel: "noreferrer" })} />}
              >
                {label}
              </Button>
            ))}
          </nav>
        </footer>
      </div>
    </section>
  )
}
