import { useId } from "react"
import { useIsMutating, useMutation } from "@tanstack/react-query"
import { toast } from "sonner"
import type { WorkNode } from "@remy/shared"
import { client, write } from "@/lib/api"
import { ColorWheel } from "@/components/icon-picker"
import { boardColors, colorLabels } from "./board-colors"

export function CardColorPicker({ n, historyScope }: { n: Pick<WorkNode, "id" | "cardColor">; historyScope?: string }) {
  const name = useId()
  const mutationKey = ["cardColor", n.id]
  const saving = useIsMutating({ mutationKey }) > 0
  const save = useMutation({
    mutationKey,
    mutationFn: (cardColor: WorkNode["cardColor"]) =>
      write("/nodes/" + n.id, "PATCH", { cardColor }, historyScope),
    onError: (error) => toast.error(error.message),
  })
  return (
    <fieldset aria-busy={saving} className="flex flex-wrap items-center gap-2.5 p-1">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">卡片标记色</legend>
      {[null, ...boardColors].map((color) => {
        const label = color ? colorLabels[color] : "默认"
        return (
          <input
            key={label}
            type="radio"
            name={name}
            data-default={color === null || undefined}
            aria-label={label}
            title={label}
            checked={n.cardColor === color}
            aria-disabled={saving}
            onChange={() => {
              if (!client.isMutating({ mutationKey })) save.mutate(color)
            }}
            className="card-swatch"
            style={
              color
                ? {
                    backgroundColor: `var(--board-tone-${color}-border-strong)`,
                    borderColor: `var(--board-tone-${color}-title)`,
                  }
                : undefined
            }
          />
        )
      })}
      <ColorWheel label="自选卡片颜色" value={n.cardColor} disabled={saving}
        onChange={(color) => save.mutate(color)} />
    </fieldset>
  )
}
