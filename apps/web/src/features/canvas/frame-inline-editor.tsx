import { useLayoutEffect, useRef, useState } from "react"
import type { Frame } from "@remy/shared"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { saveFrameEdit } from "@/lib/use-canvas"

const styles = [
  ["default", "标准"], ["inverse", "反转"], ["ghost", "轻量"],
] as const

/** The caller keys this editor by space and frame, including its unmount commit. */
export function FrameInlineEditor({ space, frame, focusTitle, titleFocused }: {
  space: string
  frame: Frame
  titleFocused: () => void
  focusTitle: number
}) {
  const input = useRef<HTMLInputElement>(null)
  const [text, setText] = useState<string | null>(null)
  const draft = useRef<string | null>(null)
  const latestFrame = useRef(frame)
  useLayoutEffect(() => { latestFrame.current = frame }, [frame])
  const commit = (frameId: string) => {
    const original = latestFrame.current
    const title = draft.current?.trim()
    draft.current = null
    if (original.id === frameId && title && title !== original.title) {
      void saveFrameEdit(space, original, { title })
    }
  }
  useLayoutEffect(() => () => commit(frame.id), [space, frame.id])
  useLayoutEffect(() => {
    if (!focusTitle) return
    input.current?.focus()
    input.current?.select()
    titleFocused()
  }, [focusTitle, titleFocused])

  return (
    <>
      <Input ref={input} size="sm" variant="ghost" className="w-44 nokey" aria-label="矩形框标题"
        maxLength={40} value={text ?? frame.title}
        onChange={(event) => {
          draft.current = event.target.value.slice(0, 40)
          setText(draft.current)
        }}
        onBlur={() => { commit(frame.id); setText(null) }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          if (event.key === "Escape") {
            event.preventDefault()
            event.stopPropagation()
            draft.current = null
            setText(null)
            event.currentTarget.blur()
          } else if (event.key === "Enter") {
            event.preventDefault()
            commit(frame.id)
            event.currentTarget.blur()
          }
        }}
      />
      <ToggleGroup size="sm" spacing={0} variant="outline" aria-label="矩形框样式"
        value={[frame.styleVariant]} onValueChange={([next]) => {
          const style = styles.find(([value]) => value === next)
          if (style && style[0] !== frame.styleVariant) void saveFrameEdit(space, frame, { styleVariant: style[0] })
        }}>
        {styles.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
      </ToggleGroup>
    </>
  )
}
