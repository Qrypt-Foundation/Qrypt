import { Builders } from "@/components/landing/builders"
import { Close } from "@/components/landing/close"
import { Community } from "@/components/landing/community"
import { ExtensionBand } from "@/components/landing/extension-band"
import { Nav } from "@/components/landing/nav"
import { Trust } from "@/components/landing/trust"
import { Walkthrough } from "@/components/landing/walkthrough"

export default function Landing() {
  return (
    <>
      <Nav />
      <main>
        <Walkthrough />
        <Builders />
        <ExtensionBand />
        <Trust />
        <Community />
        <Close />
      </main>
    </>
  )
}
