import { ArrowRightIcon } from "lucide-react"
import { LogoMark } from "@/components/brand/logo"
import { Button } from "@/components/ui/button"
import { links } from "@/lib/site"

export function Trust() {
  return (
    <section id="security" className="scroll-mt-14 py-24">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 px-6 text-center">
        <LogoMark className="size-14 text-foreground" />
        <h2 className="text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance lg:text-5xl">Post-quantum, quietly.</h2>
        <p className="max-w-xl text-lg text-pretty text-muted-foreground">
          Qrypt signs every payment with leanSPHINCS, a hash-based signature built to resist quantum computers. You don't have to think about it.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="outline" nativeButton={false} render={<a href="/inspect" />}>
            Inspect a transaction
            <ArrowRightIcon data-icon="inline-end" />
          </Button>
          <Button variant="ghost" nativeButton={false} render={<a href={links.repo} target="_blank" rel="noreferrer" />}>
            Read the code
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">Developer preview on a testnet. The wallet and its contracts are not audited yet.</p>
      </div>
    </section>
  )
}
