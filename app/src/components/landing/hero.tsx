import type { CSSProperties } from "react"
import { ArrowRightIcon, ArrowUpRightIcon, DownloadIcon } from "lucide-react"
import { GatheringMark } from "@/components/brand/gathering-mark"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { HEGOTA_EXPLORER, links } from "@/lib/site"

/** The copy fades up in sequence once the mark has mostly gathered. */
const rise = (step: number): CSSProperties => ({ animationDelay: `${900 + step * 150}ms` })

export function HeroCopy() {
  return (
    <>
      <GatheringMark className="size-[110px] text-foreground lg:[@media(min-height:800px)]:size-[150px]" />
      <Badge
        variant="outline"
        className="h-7 gap-2 px-3 text-sm motion-safe:animate-rise"
        style={rise(0)}
        render={<a href={HEGOTA_EXPLORER} target="_blank" rel="noreferrer" />}
      >
        <span aria-hidden className="size-1.5 rounded-full bg-success" />
        Live on Hegotá Devnet
      </Badge>
      <h1 className="max-w-3xl text-4xl leading-[1.02] font-semibold tracking-[-0.04em] text-balance motion-safe:animate-rise sm:text-5xl lg:text-6xl" style={rise(1)}>
        The Ethereum wallet for the quantum era.
      </h1>
      <p className="max-w-xl text-lg text-pretty text-muted-foreground motion-safe:animate-rise" style={rise(2)}>
        Send, swap and get paid. Every payment is signed with post-quantum cryptography.
      </p>
      <div className="flex flex-wrap justify-center gap-3 motion-safe:animate-rise" style={rise(3)}>
        <Button size="lg" className="h-11 px-5 text-base" nativeButton={false} render={<a href="/app" />}>
          Create a wallet
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <Button size="lg" variant="outline" className="h-11 px-5 text-base max-sm:hidden" nativeButton={false} render={<a href="/qrypt-extension.zip" download />}>
          <DownloadIcon data-icon="inline-start" />
          Download the extension
        </Button>
      </div>
      <p className="text-sm text-muted-foreground motion-safe:animate-rise" style={rise(4)}>
        Developer preview · Free test assets ·{" "}
        <a
          href={links.faucet}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 font-medium text-foreground underline-offset-4 hover:underline"
        >
          Get test ETH
          <ArrowUpRightIcon aria-hidden className="size-3.5" />
        </a>
      </p>
    </>
  )
}
