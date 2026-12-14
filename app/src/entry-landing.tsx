import { renderToString } from "react-dom/server"
import { MotionConfig } from "motion/react"
import Landing from "@/routes/landing"

/** Built by scripts/prerender.mjs; the markup goes into dist/index.html so the landing page paints before any JS runs. */
export function renderLanding() {
  return renderToString(
    <MotionConfig reducedMotion="user">
      <Landing />
    </MotionConfig>
  )
}
