import { useLayoutEffect, useRef, useState } from "react"
import { ArrowLeft, ArrowUp, CirclePlay, Link2, List } from "lucide-react"
import { RemyAvatar } from "@/components/common"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { chapters } from "./chapters"
import { GuideDemo } from "./guide-demo"
import "./guide.css"

type DemoEntry = { onPlay: (trigger: HTMLElement) => void }

function PlayDemoLabel() {
  return (
    <>
      <CirclePlay aria-hidden /> 播放演示
      <span className="ml-auto text-xs tabular-nums">约 30 秒</span>
    </>
  )
}

function Contents({ onPlay }: DemoEntry) {
  const [current, setCurrent] = useState(chapters[0].id)
  useLayoutEffect(() => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>(".guide section[id]"))
    // The browser can resolve the initial fragment before React has mounted the article.
    const target = sections.find((section) => "#" + section.id === location.hash)
    target?.scrollIntoView()
    let active = ""
    const update = () => {
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1
      const visible = sections.filter((section) => section.getBoundingClientRect().top <= 120)
      const next = (atEnd ? sections.at(-1) : visible.at(-1))?.id ?? chapters[0].id
      if (next !== active) {
        active = next
        setCurrent(next)
      }
    }
    update()
    window.addEventListener("scroll", update)
    window.addEventListener("resize", update)
    return () => {
      window.removeEventListener("scroll", update)
      window.removeEventListener("resize", update)
    }
  }, [])

  return (
    <nav aria-label="章节目录" className="guide-index hidden min-w-0 flex-col gap-3 md:flex">
      <h2 className="text-xs font-medium tracking-tight text-muted-foreground">本页目录</h2>
      <Button type="button" size="sm" className="w-full" aria-haspopup="dialog"
        onClick={(event) => onPlay(event.currentTarget)}>
        <PlayDemoLabel />
      </Button>
      <div className="flex flex-col text-sm">
        {chapters.map(({ id, title, Icon }) => (
          <a key={id} href={"#" + id} aria-current={current === id ? "location" : undefined}
            className="flex items-center gap-2 py-2 pl-3 transition-colors hover:bg-muted dark:hover:bg-muted/50">
            <Icon />
            {title}
          </a>
        ))}
      </div>
    </nav>
  )
}

function GuideHeader({ onPlay }: DemoEntry) {
  const menuButton = useRef<HTMLButtonElement>(null)
  const playAfterClose = useRef(false)

  return (
    <header className="sticky top-0 z-10 border-b bg-background">
      <div className="mx-auto flex max-w-5xl items-center gap-2 px-4 py-3 sm:px-8">
        <a href="#top" className="flex items-center gap-2 font-semibold">
          <RemyAvatar size={36} /> Remy
        </a>
        <span className="hidden text-sm text-muted-foreground md:inline">/</span>
        <span className="hidden text-sm text-muted-foreground md:inline">操作指南</span>
        <div className="ml-auto flex items-center gap-2">
          <DropdownMenu onOpenChangeComplete={(open) => {
            if (!open && playAfterClose.current) {
              playAfterClose.current = false
              onPlay(menuButton.current!)
            }
          }}>
            <DropdownMenuTrigger ref={menuButton}
              render={<Button type="button" size="sm" variant="ghost" className="md:hidden" />}>
              <List aria-hidden /> 目录
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-52" align="center">
              <DropdownMenuItem aria-haspopup="dialog" onClick={() => { playAfterClose.current = true }}>
                <PlayDemoLabel />
              </DropdownMenuItem>
              {chapters.map(({ id, title, Icon }) => (
                <DropdownMenuItem key={id} render={<a href={"#" + id} />}>
                  <Icon />
                  {title}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button nativeButton={false} role="link" render={<a href="/canvas" />} variant="outline" size="sm">
            <ArrowLeft aria-hidden /> 返回工作台
          </Button>
        </div>
      </div>
    </header>
  )
}

export default function Guide() {
  const [demo, setDemo] = useState({ open: false, session: 0, trigger: null as HTMLElement | null })
  function playDemo(trigger: HTMLElement) {
    setDemo({ open: true, session: demo.session + 1, trigger })
  }

  return (
    <div id="top" className="guide">
      <title>操作指南 · Remy</title>
      <GuideHeader onPlay={playDemo} />
      <GuideDemo {...demo} onClose={() => setDemo({ ...demo, open: false })} />
      <main className="mx-auto grid max-w-5xl items-start gap-8 px-5 py-8 sm:px-8 md:grid-cols-[12rem_minmax(0,1fr)] lg:gap-16">
        <Contents onPlay={playDemo} />
        <article className="flex min-w-0 flex-col gap-8">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-3">
              <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">操作指南</h1>
              <p className="text-sm leading-7 text-balance text-muted-foreground">
                从一页草稿开始，把想法拆成可以逐项验收的任务。
              </p>
            </div>
            <div aria-hidden className="relative w-28 shrink-0 sm:w-44">
              {["recipe-remy", "recipe-remy-ideas"].map((name) => (
                <img key={name} className="rh-art w-full last:absolute last:inset-0" alt=""
                  src={`/brand/${name}.png`} srcSet={`/brand/${name}@2x.png 2x`} width={216} height={144} />
              ))}
            </div>
          </div>
          {chapters.map(({ id, title, body }, index) => (
            <section key={id} id={id} tabIndex={-1} aria-labelledby={id + "-title"}
              className="flex flex-col gap-4 outline-none">
              <Separator />
              <h2 id={id + "-title"} className="pt-2 text-xl font-semibold tracking-tight">
                <a href={"#" + id} className="group inline-flex items-center gap-2">
                  <span aria-hidden className="text-xs tabular-nums text-muted-foreground">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  {title}
                  <Link2 aria-hidden className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
                </a>
              </h2>
              <div className="guide-section flex flex-col gap-3 text-sm">{body}</div>
            </section>
          ))}
          <footer className="flex justify-end border-t py-4">
            <Button nativeButton={false} role="link" render={<a href="#top" />} variant="ghost" size="sm">
              回到顶部 <ArrowUp aria-hidden />
            </Button>
          </footer>
        </article>
      </main>
    </div>
  )
}
