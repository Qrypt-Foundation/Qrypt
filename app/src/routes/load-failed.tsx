import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"

/** Shown when a route's code does not arrive: no connection, or a page from before a deploy that asks for a file the deploy removed. */
export default function LoadFailed() {
  return (
    <main className="flex min-h-svh">
      <Empty>
        <EmptyHeader>
          <EmptyTitle role="heading" aria-level={1}>This page did not load</EmptyTitle>
          <EmptyDescription>Check your connection, then reload. If Qrypt was just updated, reloading opens the new version.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => window.location.reload()}>Reload</Button>
        </EmptyContent>
      </Empty>
    </main>
  )
}
