"use client";

import { Activity, ChartNoAxesCombined, ListChecks, ScrollText, SlidersHorizontal, SquarePen } from "lucide-react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { percent } from "@/lib/contracts/device";
import type { CaseMetrics, CaseResult, Channel, DeviceConfig, DevicePoint, LogEntry, OperatingCase } from "@/lib/contracts/generated";

type Props = {
  config: DeviceConfig;
  curve: DevicePoint[];
  logs: LogEntry[];
  test?: CaseResult;
  testing: boolean;
  selected: string;
  onSelect: (id: string) => void;
  onEdit?: (section: "goals" | "guides" | "cases") => void;
};

const tabs = [
  ["goals", "目标验收", ListChecks], ["guides", "变量", SlidersHorizontal],
  ["cases", "工况输出", Activity], ["curve", "收敛曲线", ChartNoAxesCombined], ["logs", "日志", ScrollText],
] as const;
const kinds = { min: "≥", max: "≤", target: "=", ratio: "分光比" };
const levels = { info: ["信息", "text-muted-foreground"], warning: ["警告", "text-warning"], error: ["错误", "text-destructive"] };
const panel = "h-full min-h-0 min-w-0 overflow-hidden border-t bg-panel text-xs tabular-nums";
const table = "w-full text-left text-xs [&_th]:bg-card [&_th]:font-normal [&_th]:text-muted-foreground [&_th]:py-1 [&_td]:py-1.5 [&_td]:px-3 [&_th]:px-3 [&_tr]:border-b [&_tbody_tr:hover]:bg-hover/50";
const muted = "text-[11px] text-muted-foreground";
const channel = (c: Channel) => `${c.port} · ${c.mode}`;
const number = (v: number) => Number(v.toPrecision(5)).toString();
const reference = (c?: OperatingCase | CaseMetrics) => c?.normalization === "single" ? "单路参考" : "总入射";

function Heading({ title, edit }: { title: string; edit?: () => void }) {
  return <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs font-medium text-heading">
    {title}
    {edit && <button type="button" onClick={edit} aria-label={`编辑${title}`} className="flex items-center gap-1 rounded px-1 text-accent-foreground hover:bg-accent"><SquarePen size={12} />编辑</button>}
  </div>;
}

function Outputs({ conditions, metrics, selected, onSelect }: {
  conditions: (OperatingCase | CaseMetrics)[];
  metrics: CaseMetrics[];
  selected?: string;
  onSelect?: Props["onSelect"];
}) {
  return conditions.map(c => {
    const data = metrics.find(m => m.id === c.id);
    const name = <><span className="break-all font-semibold">{c.id}</span> · {c.wavelength} nm</>;
    return <section key={c.id} className="border-b text-xs">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 bg-card px-3 py-2">
        {onSelect ? <button type="button" aria-pressed={selected === c.id} onClick={() => onSelect(c.id)} className="rounded px-1.5 py-0.5 text-chart-1 hover:bg-hover aria-pressed:bg-wave-selected aria-pressed:text-wave-foreground">{name}</button> : name}
        <span className={muted}>{reference(c)}归一化</span>
        {data && <span className={muted}>入射 {number(data.incidentPower)}　参考 {number(data.referencePower)}</span>}
        <span className="ml-auto text-heading">{data ? `总输出 ${percent(data.total)}` : "待运行"}</span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(158px,1fr))] gap-x-5 gap-y-2 px-4 py-2">
        {data ? data.outputs.map(out => <div key={channel(out)} className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate" title={channel(out)}>{channel(out)}</span><span className="font-mono text-chart-1">{percent(out.power)}</span>
        </div>) : "inputs" in c && <span className="break-all text-muted-foreground">输入　{c.inputs.map(channel).join(" + ")}</span>}
      </div>
    </section>;
  });
}

function Variables({ config, point, onEdit }: Pick<Props, "config" | "onEdit"> & { point?: DevicePoint }) {
  const variables = config.variables ?? [];
  const topology = config.mode === "topology" || config.mode === "joint";
  return <>
    <Heading title={`几何变量 · ${variables.length}`} edit={onEdit && (() => onEdit("guides"))} />
    {variables.length > 0 && <table className={table}>
      <thead><tr><th>波导 / 控制点</th><th>参数</th><th>初值 (nm)</th><th>当前值 (nm)</th><th>范围 (nm)</th></tr></thead>
      <tbody>{variables.map((v, i) => {
        const initial = config.guides?.find(g => g.id === v.guide)?.points[v.point]?.[v.parameter];
        const value = point?.valuesNm[i];
        return <tr key={`${v.guide}.${v.point}.${v.parameter}`}>
          <td className="break-all">{v.guide} · P{v.point + 1}</td><td>{v.parameter === "widthNm" ? "宽度" : "中心 Y"}</td>
          <td>{initial == null ? "—" : number(initial)}</td><td className="text-chart-1">{value == null ? "—" : number(value)}</td><td>{v.lower} – {v.upper}</td>
        </tr>;
      })}</tbody>
    </table>}
    {topology && <p className="px-3 py-2 text-xs">拓扑密度范围　{config.densityLower ?? 0} – {config.densityUpper ?? 1}</p>}
    {!topology && !variables.length && <p className="px-3 pb-3 text-xs text-muted-foreground">未设置可调变量</p>}
  </>;
}

function Convergence({ curve }: Pick<Props, "curve">) {
  const last = curve.at(-1);
  if (!last?.terms.length) return <p className="p-3 text-xs text-muted-foreground">{last ? "未设置目标，无损失曲线" : "等待迭代数据"}</p>;
  return <figure className="px-3 py-2 text-xs">
    <figcaption className="mb-2 flex items-center gap-4 text-muted-foreground">加权总损失 <span className="font-mono text-chart-2">{number(last.loss)}</span> 第 {last.iteration} 次迭代</figcaption>
    <ResponsiveContainer width="100%" height={140} minWidth={0}>
      <LineChart data={curve} title="加权总损失随迭代次数变化" margin={{ right: 15, top: 6 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
        <XAxis dataKey="iteration" type="number" allowDecimals={false} domain={[0, Math.max(1, last.iteration)]} stroke="var(--muted-foreground)" tickLine={false} />
        <YAxis tickFormatter={number} stroke="var(--muted-foreground)" tickLine={false} axisLine={false} width={76} />
        <Tooltip labelFormatter={i => `迭代 ${i}`} contentStyle={{ background: "var(--popover)", borderColor: "var(--border)" }} />
        <Line name="总损失" dataKey="loss" stroke="var(--chart-2)" strokeWidth={2} dot={curve.length < 16} isAnimationActive={false} />
      </LineChart>
    </ResponsiveContainer>
  </figure>;
}

export function DeviceResults({ config, curve, logs, test, testing, selected, onSelect, onEdit }: Props) {
  if (testing) return <section className={`${panel} overflow-y-auto`}>
    <Heading title="固定结构复测" />
    {test ? <Outputs conditions={[test]} metrics={[test]} /> : <p className="px-3 py-2 text-muted-foreground">待运行复测</p>}
  </section>;

  const point = curve.at(-1);
  const goals = config.objectives ?? [];
  const variables = <Variables config={config} point={point} onEdit={onEdit} />;
  return <Tabs defaultValue="goals" className={`${panel} gap-0`}>
    <div className="shrink-0 overflow-x-auto border-b bg-chrome px-2">
      <TabsList variant="line" aria-label="器件分析" className="h-9">
        {tabs.map(([id, label, Icon]) => <TabsTrigger key={id} value={id} className="h-full text-xs"><Icon />{label}</TabsTrigger>)}
      </TabsList>
    </div>
    <TabsContent value="goals" className="min-h-0 overflow-auto">
      <Heading title={point && point.terms.length ? `达标 ${point.terms.filter(t => t.met).length} / ${point.terms.length}　总损失 ${number(curve[0].loss)} → ${number(point.loss)}${point.highLowGap == null ? "" : `　高低电平差 ${percent(point.highLowGap)}`}` : `验收目标 · ${goals.length}`} edit={onEdit && (() => onEdit("goals"))} />
      {goals.length ? <table className={table}>
        <thead><tr><th>工况 / 目标</th><th>输出模式</th><th>要求 / 容差</th>{point && <><th>初始 → 当前实测</th><th>验收</th></>}</tr></thead>
        <tbody>{goals.map(goal => {
          const term = point?.terms.find(t => t.objective.id === goal.id);
          const ratio = goal.kind === "ratio";
          return <tr key={goal.id} className={selected === goal.case ? "bg-wave-selected/40" : undefined}>
            <td className="break-all"><button type="button" aria-pressed={selected === goal.case} className="text-chart-1 hover:underline" onClick={() => onSelect(goal.case)}>{goal.case}</button><div className={muted}>{goal.id} · 权重 {goal.weight ?? 1}</div></td>
            <td className="break-all">{goal.outputs.map(channel).join(ratio ? " / " : " + ")}<div className={muted}>{ratio ? "所选通道占比" : `${reference(config.cases.find(c => c.id === goal.case))}归一化`}</div></td>
            <td>{ratio ? goal.ratios?.map(percent).join(" / ") : `${kinds[goal.kind]} ${goal.target == null ? "—" : percent(goal.target)}`}
              <div className={muted}>容差 {percent(goal.tolerance ?? 0)}{goal.threshold != null && ` · 判决 ${goal.kind === "min" ? ">" : "<"} ${percent(goal.threshold)}`}</div>
            </td>
            {point && <><td className="text-heading">{point.iteration > 0 && <div className={muted}>{curve[0].terms.find(t => t.objective.id === goal.id)?.measured.map(percent).join(" / ")} →</div>}{term?.measured.map(percent).join(" / ") ?? "—"}{term && <div className={muted}>损失 {number(term.loss)}</div>}</td>
              <td className="whitespace-nowrap">{term ? <span className={term.met ? "text-success" : "text-warning"}>{term.met ? "达标" : "未达标"}</span> : "—"}
                {term?.decision != null && <div className={muted}>判决 {Number(term.decision)}</div>}
              </td></>}
          </tr>;
        })}</tbody>
      </table> : <p className="px-3 pb-2 text-xs text-muted-foreground">未设置验收目标，可在「工况输出」查看各模式功率。</p>}
      {!point && variables}
    </TabsContent>
    <TabsContent value="guides" className="min-h-0 overflow-auto">{variables}</TabsContent>
    <TabsContent value="cases" className="min-h-0 overflow-auto">
      <Heading title={`工况 · ${config.cases.length}`} edit={onEdit && (() => onEdit("cases"))} />
      <Outputs conditions={config.cases} metrics={point?.cases ?? []} selected={selected} onSelect={onSelect} />
    </TabsContent>
    <TabsContent value="curve" className="min-h-0 overflow-auto"><Convergence curve={curve} /></TabsContent>
    <TabsContent value="logs" className="min-h-0 overflow-auto text-xs">
      {!logs.length && <p className="p-3 text-muted-foreground">暂无运行日志</p>}
      {logs.map(log => <div key={log.sequence} className="grid grid-cols-[5rem_3rem_1fr] border-b px-3 py-1.5 hover:bg-hover/50">
        <span className="text-muted-foreground">迭代 {log.iteration}</span><span className={levels[log.level][1]}>{levels[log.level][0]}</span><span className="break-all">{log.message}</span>
      </div>)}
    </TabsContent>
  </Tabs>;
}
