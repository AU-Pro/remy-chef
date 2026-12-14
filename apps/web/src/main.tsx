import { lazy, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { MotionConfig } from "motion/react"
import "@xyflow/react/dist/style.css"
import "./index.css"
import "./flow.css"
import "./components/scenes/corner-scene.css"
import "./features/inspector/editor.css"
import "./features/dock/dock-rail.css"
import { client, useLiveUpdates } from "./lib/api"
import { ThemeProvider } from "./components/theme"
import { Loading, PromptProvider } from "./components/common"
import { TooltipProvider } from "./components/ui/tooltip"

const isGuide = location.pathname === "/guide"
const Guide = lazy(() => import("./features/guide/guide"))
const Workbench = lazy(() =>
  import("./app/workbench").then(({ Workbench }) => ({ default: Workbench })),
)

function LiveWorkbench() {
  useLiveUpdates()
  return (
    <PromptProvider>
      <Workbench />
    </PromptProvider>
  )
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <ThemeProvider>
      <MotionConfig reducedMotion="user">
        <TooltipProvider delay={400}>
          <Suspense fallback={<Loading label={isGuide ? "正在载入操作指南" : "正在载入工作台"} />}>
            {isGuide ? <Guide /> : <LiveWorkbench />}
          </Suspense>
        </TooltipProvider>
      </MotionConfig>
    </ThemeProvider>
  </QueryClientProvider>,
)
