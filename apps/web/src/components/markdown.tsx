import { createContext, useContext, useState } from "react"
import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { MediaUrl } from "@remy/shared"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

type ImageLoad = { failed: boolean; attempt: number; loaded: boolean }

export function reduceImageLoad(state: ImageLoad, event: "error" | "retry" | "load"): ImageLoad {
  if (event === "error") return { failed: true, attempt: state.attempt, loaded: false }
  if (event === "retry") return { failed: false, loaded: false, attempt: state.attempt + 1 }
  return { failed: false, attempt: state.attempt, loaded: true }
}

export function MediaImage({
  src, alt, localMediaOnly = false, initialFailed = false,
}: {
  src?: string | null
  alt?: string | null
  localMediaOnly?: boolean
  initialFailed?: boolean
}) {
  const [state, setState] = useState<ImageLoad>(() => ({
    failed: initialFailed,
    attempt: 0,
    loaded: false,
  }))
  const label = alt?.trim() || "图片"
  const allowed = !!src && (!localMediaOnly || MediaUrl.safeParse(src).success)
  if (!allowed) {
    return <span className="text-muted-foreground">{alt?.trim() || "已拦截的外部图片"}</span>
  }
  if (state.failed) {
    return (
      <span role="status" className="inline-flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {label}
        <Button type="button" size="xs" variant="outline" onClick={() => setState((current) => reduceImageLoad(current, "retry"))}>
          重试
        </Button>
      </span>
    )
  }
  return (
    <span className="relative block min-w-0">
      {!state.loaded && <Skeleton className="h-24 w-full" />}
      <img
        key={state.attempt}
        src={src}
        alt={label}
        loading="lazy"
        decoding="async"
        className="markdown-image"
        onLoad={() => setState((current) => reduceImageLoad(current, "load"))}
        onError={() => setState((current) => reduceImageLoad(current, "error"))}
      />
    </span>
  )
}

const LocalMedia = createContext(false)

function MarkdownImg({ src, alt }: { src?: string | null; alt?: string | null }) {
  return <MediaImage key={src} src={src} alt={alt} localMediaOnly={useContext(LocalMedia)} />
}

export function MarkdownPreview({ text, localMediaOnly = false }: { text: string; localMediaOnly?: boolean }) {
  return (
    <LocalMedia.Provider value={localMediaOnly}>
      <article className="markdown">
        <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{ img: MarkdownImg }}>
          {text}
        </Markdown>
      </article>
    </LocalMedia.Provider>
  )
}
