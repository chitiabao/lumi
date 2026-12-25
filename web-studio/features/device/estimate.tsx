import { request } from "@/lib/api/live";
import { estimateSchema } from "@/lib/contracts/estimate";
import type { Budget, DeviceConfig, EstimateResponse, Interval } from "@/lib/contracts/generated";

export async function checkDevice(config: DeviceConfig, gridNm: number | null, configVersion: number, signal: AbortSignal) {
  const data = await request("/api/estimate", estimateSchema, signal, { configVersion, config: { ...config, gridNm } });
  if (data.configVersion !== configVersion || (data.gridNm !== gridNm && data.gridNm !== null)) throw new Error("预检版本或网格不一致，请重新检测。");
  return data;
}

const risks = { normal: "正常", tight: "余量紧张", insufficient: "资源不足" };
export function riskLabel(data?: EstimateResponse) {
  if (!data) return "检测中";
  if (Object.keys(data.errors).length) return "配置错误";
  if (!data.decision || !data.size || !data.gridNm) return "未判定";
  return `${data.decision.conservative ? "保守模式 · " : ""}${risks[data.decision.risk]}`;
}
export function canSolve(data?: EstimateResponse) {
  return !!data?.decision && !!data.size && !!data.gridNm && !Object.keys(data.errors).length && data.decision.risk !== "insufficient";
}
function bytes(n?: number | null) {
  if (n == null) return "未知";
  const index = n > 0 ? Math.min(4, Math.floor(Math.log2(Math.max(1,n))/10)) : 0;
  return `${Number((n/1024**index).toPrecision(3))} ${["B","KiB","MiB","GiB","TiB"][index]}`;
}
function range(v?: Interval | null) {
  return v ? `${bytes(v.low)}–${bytes(v.high)}` : "未知";
}
function budget(b?: Budget | null) {
  return b && `预留 ${bytes(b.reserved)} · 预算 ${bytes(b.budget)} · 缺口 ${bytes(b.deficit)}`;
}
export function Resources({ data, failure, refresh }: { data?: EstimateResponse; failure: string; refresh: () => void }) {
  const { size, decision, snapshot, estimate } = data ?? {};
  const work = estimate?.workload;
  return <div className="space-y-1 break-words border-t pt-2 text-xs leading-relaxed">
    <div className="flex items-center justify-between gap-1">
      <strong className={canSolve(data) && !decision?.conservative && decision?.risk === "normal" ? "text-success" : "text-warning"}>{failure ? "未检测" : riskLabel(data)}</strong>
      <button className="text-accent-foreground hover:underline" type="button" onClick={refresh}>重新检测</button>
    </div>
    {failure && <p className="text-warning">{failure}</p>}
    {size && <p>{data?.gridNm} nm · 完整 {size.fullColumns} × {size.fullRows} · {size.cells.toLocaleString("en-US")} 格</p>}
    {snapshot && <p>峰值 {range(estimate?.peakBytes)}<br />可用内存 {bytes(snapshot.availableBytes)}</p>}
    {Object.entries(data?.errors ?? {}).map(([field, text]) => <p key={field} className="text-destructive">{field} · {text}</p>)}
    {decision?.reasons.map((text,i) => <p className="text-warning" key={i}>{text}</p>)}
    {decision?.suggestions.map((text,i) => <p key={i}>{text}</p>)}
    {snapshot && <details className="text-muted-foreground"><summary className="cursor-pointer text-accent-foreground">资源与计算量详情</summary>
      <p>采样 {snapshot.sampledAt} · 在算任务可能影响余量，提交和出队时重新检测。</p>
      <p>内存总量 {bytes(snapshot.totalBytes)} · 可用 {bytes(snapshot.availableBytes)}</p><p>{budget(decision?.memory)}</p>
      <p>结果盘可用 {bytes(snapshot.diskFreeBytes)} · 结果 {range(estimate?.outputBytes)} · 写入 {range(estimate?.writeBytes)}</p><p>{budget(decision?.disk)}</p>
      <p>CPU {snapshot.cpuCount ?? "未知"} 核 · 负载 {snapshot.cpuPercent == null ? "未知" : `${snapshot.cpuPercent}%`}</p>
      {work && <p>标定 {work.calibrations} · 正向 {work.forward} · 伴随 {work.adjoint} · {work.cellSolves.toLocaleString("en-US")} 格次</p>}
      <p>{estimate?.seconds ? `预计 ${estimate.seconds.low.toFixed(1)}–${estimate.seconds.high.toFixed(1)} 秒` : "本机计时样本不足"}</p>
      <p>{estimate?.extrapolated && "超出样本范围，外推不确定性较高。"}{estimate?.basis}</p>
    </details>}
  </div>;
}
