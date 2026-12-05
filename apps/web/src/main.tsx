import { createRoot } from "react-dom/client"
import { QueryClientProvider } from "@tanstack/react-query"
import { MotionConfig } from "motion/react"
import "@xyflow/react/dist/style.css"
import "./index.css"
import "./flow.css"
import { client } from "./lib/api"
import { ThemeProvider } from "./components/theme"
import { PromptProvider } from "./components/common"
import { TooltipProvider } from "./components/ui/tooltip"
import { Workbench } from "./app/workbench"

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <ThemeProvider>
      <MotionConfig reducedMotion="user">
        <TooltipProvider delay={400}>
          <PromptProvider>
            <Workbench />
          </PromptProvider>
        </TooltipProvider>
      </MotionConfig>
    </ThemeProvider>
  </QueryClientProvider>,
)
