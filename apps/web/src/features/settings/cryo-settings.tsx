import { useState } from "react"
import { useMutation } from "@tanstack/react-query"
import { toast } from "sonner"
import { cryoNames, cryoThresholds, defaultCryoThresholds, type CryoSpace, type CryoThresholds } from "@remy/shared"
import { Failure, Field, Loading } from "@/components/common"
import { FridgeIcon } from "@/components/scenes/rubber-hose-icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useResource, write } from "@/lib/api"

export function CryoSettings() {
  const query = useResource<CryoSpace>("/cryo")
  if (query.error) return <Failure error={query.error} retry={query.refetch} />
  if (!query.data) return <Loading label="正在读取冷藏室设置" />
  const saved = query.data.thresholds
  return <ThresholdForm key={JSON.stringify(saved)} saved={saved} />
}

function ThresholdForm({ saved }: { saved: CryoThresholds }) {
  const [days, setDays] = useState(saved)
  const parsed = cryoThresholds.safeParse(days)
  const save = useMutation({
    mutationFn: (thresholds: CryoThresholds) => write("/cryo/thresholds", "PUT", thresholds),
    onSuccess: () => toast.success("已保存分档天数"),
  })
  return (
    <form className="flex flex-col gap-3" onSubmit={(event) => {
      event.preventDefault()
      if (parsed.success) save.mutate(parsed.data)
    }}>
      <div className="flex flex-col gap-0.5">
        <span className="flex items-center gap-1.5 text-sm font-medium"><FridgeIcon />冷藏室</span>
        <p className="text-xs text-muted-foreground">
          从上次推进或解冻起算，满指定天数后进入对应档位。启动时和每小时巡检，达到「冷冻」天数时提醒。
        </p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {(["chilled", "frozen", "freezeDried"] as const).map((key) => (
          <Field label={cryoNames[key] + "（天）"} key={key}>
            <Input size="sm" type="number" min={1} step={1} required
              value={days[key] || ""}
              onChange={(event) => setDays({ ...days, [key]: Number(event.target.value) })} />
          </Field>
        ))}
      </div>
      {!parsed.success && <p role="status" className="text-xs">请按从小到大的顺序填写三个正整数。</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!parsed.success || save.isPending}>保存分档天数</Button>
        <Button type="button" variant="ghost" size="sm"
          onClick={() => setDays(defaultCryoThresholds)}>恢复默认值</Button>
      </div>
      {save.error && <Failure error={save.error} retry={() => parsed.success && save.mutate(parsed.data)} />}
    </form>
  )
}
