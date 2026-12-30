import { ArrowRightIcon } from "lucide-react"
import { DeveloperPreview } from "@/components/brand/developer-preview"
import { Wordmark } from "@/components/brand/logo"
import { Button } from "@/components/ui/button"
import { links } from "@/lib/site"

const NAV = [
  { href: "#wallet", label: "Wallet" },
  { href: "#builders", label: "Builders" },
  { href: "#extension", label: "Extension" },
  { href: "#security", label: "Security" },
  { href: links.repo, label: "GitHub" },
]

export function Nav() {
  return (
    <header className="sticky top-0 z-20 bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-6">
        <div className="flex items-center gap-3">
          <a href="/" aria-label="Qrypt home">
            <Wordmark />
          </a>
          <DeveloperPreview className="max-[22.5rem]:hidden" />
        </div>
        <nav aria-label="Main" className="hidden items-center gap-1 md:flex">
          {NAV.map(({ href, label }) => (
            <Button key={label} variant="ghost" size="sm" nativeButton={false} render={<a href={href} />}>
              {label}
            </Button>
          ))}
        </nav>
        <Button size="sm" nativeButton={false} render={<a href="/app" />}>
          Open app
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
      </div>
    </header>
  )
}
