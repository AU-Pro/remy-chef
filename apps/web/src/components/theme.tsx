import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import type { Settings } from "@remy/shared"
import { act, write, useResource } from "@/lib/api"
import { Toaster } from "@/components/ui/sonner"
import { Loading, Failure } from "./common"
const Theme = createContext<{
  settings: Settings
  resolvedTheme: "light" | "dark"
  change: (v: Partial<Settings>) => void
} | null>(null)
export function ThemeProvider({ children }: { children: ReactNode }) {
  const q = useResource<Settings>("/settings")
  const [dark, setDark] = useState(
    () => matchMedia("(prefers-color-scheme:dark)").matches,
  )
  useEffect(() => {
    const m = matchMedia("(prefers-color-scheme:dark)")
    const cb = () => setDark(m.matches)
    m.addEventListener("change", cb)
    return () => m.removeEventListener("change", cb)
  }, [])
  const resolvedTheme =
    q.data?.theme === "system" || !q.data
      ? dark
        ? "dark"
        : "light"
      : q.data.theme
  useEffect(() => {
    document.documentElement.classList.toggle("dark", resolvedTheme === "dark")
    document.documentElement.style.colorScheme = resolvedTheme
  }, [resolvedTheme])
  if (q.error) return <Failure error={q.error} retry={q.refetch} />
  if (!q.data) return <Loading label="正在读取工作台设置" />
  return (
    <Theme.Provider
      value={{
        settings: q.data,
        resolvedTheme,
        change: (v) => void act(() => write("/settings", "PATCH", v)),
      }}
    >
      {children}
      <Toaster theme={resolvedTheme} />
    </Theme.Provider>
  )
}
export function useTheme() {
  return useContext(Theme)!
}
