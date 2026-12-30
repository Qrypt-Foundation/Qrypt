import { DownloadIcon } from "lucide-react"
import { LogoMark } from "@/components/brand/logo"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Separator } from "@/components/ui/separator"

export function ExtensionBand() {
  return (
    <section id="extension" className="scroll-mt-14 bg-card py-24 text-card-foreground">
      <div className="mx-auto grid max-w-6xl gap-12 px-6 md:grid-cols-2 md:items-center">
        <div className="flex flex-col items-start gap-4">
          <h2 className="text-4xl leading-[1.05] font-semibold tracking-[-0.04em] text-balance lg:text-5xl">And in your browser.</h2>
          <p className="max-w-md text-lg text-pretty text-muted-foreground">
            The Qrypt extension connects to apps the way you expect. Approve, sign, done.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <Button size="lg" nativeButton={false} render={<a href="/qrypt-extension.zip" download />}>
              <DownloadIcon data-icon="inline-start" />
              Download the extension
            </Button>
            <Button size="lg" variant="outline" nativeButton={false} render={<a href="/dapp" />}>
              Try it with a demo app
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Unzip it and load it unpacked in Chrome. If you have an older Qrypt extension, remove it first.</p>
        </div>
        <div role="img" aria-label="The Qrypt extension asking to connect to a dapp" className="flex justify-center md:justify-end">
          <Card aria-hidden className="w-full max-w-80 shadow-xl">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <LogoMark className="size-4" />
                Qrypt
              </CardTitle>
              <CardAction>
                <Badge variant="secondary">Account 1</Badge>
              </CardAction>
            </CardHeader>
            <Separator />
            <CardContent className="flex flex-col gap-3">
              <p className="text-base font-semibold">Connect to a dapp</p>
              <CardDescription className="rounded-lg bg-muted p-3">Wants to see your address and request payments.</CardDescription>
              <div className="rounded-lg bg-primary py-2.5 text-center font-semibold text-primary-foreground">Connect</div>
            </CardContent>
          </Card>
        </div>
      </div>
    </section>
  )
}
