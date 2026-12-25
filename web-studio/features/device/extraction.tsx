"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DeviceProject } from "@/lib/api/projects";
import { models, type ChipLibraryEntry } from "@/lib/api/models";
import { chips, sameData, type Summary } from "@/lib/api/chip";
import type { ChipExtraction, ChipExtractionPreflight, ChipExtractionRequest, ChipModelChange, ChipModelChangePreview, DeviceResult, Port } from "@/lib/contracts/generated";

type Target = { projectId: string; revision: number; path: string; baselineId?: string; open: (revision: number) => Promise<void> };
type Props = {
  result: DeviceResult;
  project: DeviceProject;
  wavelengths?: number[];
  target?: Target;
  openChip?: (id: string, revision: number, selection: string) => Promise<void>;
  onSaved?: () => void;
};
function reversedCoupler(ports:Port[]) {
  const center=(id:string)=>ports.find(p=>p.id===id)?.centerNm;
  return ports.length===4 && center('IN1')!==undefined && center('IN2')!==undefined &&
    center('IN1')===center('OUT2') && center('IN2')===center('OUT1');
}
const message = (cause: unknown) => cause instanceof Error ? cause.message : "操作失败，请重试。";
const taskStatus = { queued: "排队中", running: "提取中", cancelled: "已取消", interrupted: "已中断", failed: "提取失败", complete: "校准完成", published: "已发布" };
const attemptStatus = { queued: "复测排队中", running: "复测中", cancelling: "复测取消中", cancelled: "复测已取消", interrupted: "复测中断", failed: "复测失败", complete: "复测完成" };

function targets(ports: Port[], side: string) {
  return ports.filter(p => p.side === side).map((_, i) => `${side === 'left' ? 'IN' : 'OUT'}${i + 1}`);
}

export function extractionReason({ result, project }: Props) {
  const ports = result.config.ports ?? [];
  if (["left", "right"].some(side => !ports.some(p => p.side === side))) return "至少需要一个左侧输入和一个右侧输出。";
  if (ports.some(port => port.modes.length !== 1 || port.modes[0] !== "TE0")) return "仅支持左入右出的单模 TE0 器件，不能提取含 TE1 或多模式端口。";
  if (new Set(ports.map(port => port.id)).size !== ports.length) return "器件端口 ID 不能重复。";
  if (!project.taskId || project.taskId !== result.taskId) return "项目任务与当前结果不一致，请先保存当前结果。";
  if (!project.structureVersion || project.structureVersion !== result.structure.version) return "项目结构版本与当前结果不一致，请先保存当前结果。";
  return "";
}

export function suggestedMapping(config: DeviceResult["config"]) {
  const mapping: Record<string, string> = Object.create(null);
  for (const side of ["left", "right"]) {
    const ports = config.ports.filter(port => port.side === side).sort((a, b) => b.centerNm - a.centerNm || a.id.localeCompare(b.id));
    const names = targets(ports, side);
    const remaining = names.filter(name => !ports.some(port => port.id === name));
    for (const port of ports) mapping[port.id] = names.includes(port.id) ? port.id : remaining.shift()!;
  }
  return mapping;
}

export function validateExtraction(ports: Port[], mapping: Record<string, string>, sampleText: string, id: string) {
  const wavelengths = sampleText.trim().split(/\s*[,，]\s*|\s+/).map(value => /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN);
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id)) return "库 ID 须以英文字母开头，限 64 位英文字母、数字、下划线或连字符。";
  if (wavelengths.length > 501 || wavelengths.some(nm => !(nm >= 1200 && nm <= 1700 && Number(nm.toFixed(2)) === nm))) return "请输入 1–501 个 1200–1700 nm 的波长，最多两位小数，用逗号或空格分隔。";
  if (new Set(wavelengths).size !== wavelengths.length) return "采样波长不能重复。";
  if (ports.some(port => !targets(ports, port.side).includes(mapping[port.id]))) return "输入端口只能映射到对应的 IN 通道，输出端口只能映射到对应的 OUT 通道。";
  if (new Set(ports.map(port => mapping[port.id])).size !== ports.length) return "端口映射不能重复。";
  return wavelengths.sort((a, b) => a - b);
}

const metrics = z.object({
  amplitudeError: z.number().nonnegative(), powerError: z.number().nonnegative(), incidentError: z.number().nonnegative(),
  reflectionPower: z.number().nonnegative(), maxSingularValue: z.number().nonnegative(),
});
const calibration = z.object({
  verified: z.literal(true), scope: z.string().optional(),
  records: z.record(z.string(), z.object({ wavelengthNm: z.number(), continuous: metrics, solid: metrics, straight: metrics.omit({ maxSingularValue: true }).optional() })),
});

export function previewExtraction(request: ChipExtractionRequest, entry: ChipLibraryEntry, samples?: number[]) {
  if (entry.taskId !== request.taskId || entry.structureVersion !== request.structureVersion || entry.deviceProjectId !== request.deviceProjectId ||
    entry.id !== request.id || entry.version !== request.version || entry.name !== request.name || !sameData(entry.portMap, request.portMap)) throw new Error("预览与当前项目、任务、结构版本或端口映射不一致。");
  const parsed = calibration.safeParse(entry.model.calibration);
  if (!parsed.success) throw new Error("校准未通过或校准记录不完整，无法发布。");
  const rows = Object.values(parsed.data.records).sort((a, b) => a.wavelengthNm - b.wavelengthNm);
  const { minNm, maxNm } = entry.model;
  const waves = Object.keys(entry.model.samples).map(Number).sort((a, b) => a - b);
  if (!waves.length || !sameData(rows.map(row => row.wavelengthNm), waves) || minNm !== waves[0] || maxNm !== waves.at(-1) ||
    request.wavelengths.some(nm => !waves.includes(nm)) || (samples && !sameData(samples, waves)) || (!request.mergeVersion && waves.length !== request.wavelengths.length)) throw new Error("校准波长与采样不一致，请重新预览。");
  return { rows, minNm, maxNm, scope: parsed.data.scope };
}

const format = (value: number) => Number(value.toPrecision(6)).toString();
export function CalibrationPreview({ preview }: { preview: ReturnType<typeof previewExtraction> }) {
  return <section className="space-y-2 rounded-md border bg-panel p-3">
    <h4 className="font-medium">校准预览 · 适用范围 {preview.minNm}–{preview.maxNm} nm，仅限 {preview.rows.length} 个已采样波长</h4>
    <div className="max-h-52 overflow-auto"><table className="w-full text-right whitespace-nowrap tabular-nums">
      <thead className="sticky top-0 bg-panel"><tr><th>波长 (nm)</th><th>结构</th><th>复振幅误差</th><th>功率误差</th><th>入射误差</th><th>反射功率比</th><th>最大奇异值</th><th>能量上限 (σ²)</th></tr></thead>
      <tbody>{preview.rows.flatMap(row => (["continuous", "solid", "straight"] as const).map(stage => {
        const data = row[stage];
        if (!data) return null;
        const sigma = 'maxSingularValue' in data ? data.maxSingularValue : undefined;
        return <tr key={`${row.wavelengthNm}-${stage}`}><td>{row.wavelengthNm}</td><td>{{ continuous: '连续', solid: '固化', straight: '直波导参考' }[stage]}</td><td>{format(data.amplitudeError)}</td><td>{format(data.powerError)}</td><td>{format(data.incidentError)}</td><td>{format(data.reflectionPower * 100)}%</td><td>{sigma === undefined ? '—' : format(sigma)}</td><td>{sigma === undefined ? '—' : `${format(sigma ** 2 * 100)}%`}</td></tr>;
      }))}</tbody>
    </table></div>
    {preview.scope && <p className="text-muted-foreground">{preview.scope}</p>}
  </section>;
}

const interval = z.object({ low: z.number(), high: z.number() }).nullish();
const resources = z.object({ estimate: z.object({ peakBytes: interval, seconds: interval, writeBytes: interval }), decision: z.object({ risk: z.enum(['normal', 'tight', 'insufficient']), reasons: z.array(z.string()) }) });
function Preflight({ info }: { info: ChipExtractionPreflight }) {
  const data = resources.safeParse(info.resources).data;
  const range = (value: z.infer<typeof interval>, scale = 1) => value ? `${Math.ceil(value.low / scale)}–${Math.ceil(value.high / scale)}` : '未知';
  return <section className="rounded-md border p-3 space-y-1 break-words">
    <p>预计求解 {info.solves} 次 · {info.wavelengths.length} 个采样点 · {info.wavelengths.join('、')} nm</p>
    {data && <p>资源{{ normal: '正常', tight: '紧张', insufficient: '不足' }[data.decision.risk]} · 内存 {range(data.estimate.peakBytes, 1048576)} MiB · 写入 {range(data.estimate.writeBytes, 1048576)} MiB · 耗时 {range(data.estimate.seconds)} 秒</p>}
    {[...new Set([...info.issues, ...(data?.decision.reasons ?? [])])].map(text => <p key={text} className="text-warning">{text}</p>)}
  </section>;
}

function modelLabel(value: unknown) {
  const state = z.object({ model: z.string(), version: z.string() }).safeParse(value);
  return state.success ? `${state.data.model} · ${state.data.version}` : "未知模型";
}
function ReplacementPreview({ preview }: { preview: ChipModelChangePreview }) {
  return <section className="space-y-1 rounded-md border p-3 break-all">
    <h4>影响路径 · 来源 r{preview.intent.expectedRevision} {preview.intent.baselineId && `· 基线 ${preview.intent.baselineId}`}</h4>
    {preview.restoredPaths.length > 0 && <p className="text-warning">将先恢复基线模型：{preview.restoredPaths.join("、")}</p>}
    {[...new Set([...preview.paths, ...preview.restoredPaths])].map(path => <p key={path}>{path} · {preview.intent.operation === 'place' ? '新增实例' : `${modelLabel(preview.before[path])} → ${modelLabel(preview.after[path])}`}</p>)}
    {preview.staleRuns.length > 0 && <p>旧修订结果将过期：{preview.staleRuns.join("、")}</p>}
    {preview.missing.length > 0 && <p role="alert">缺少采样：{preview.missing.join("、")} nm</p>}
    {preview.conflicts.length > 0 && <div role="alert" className="text-destructive">模型或参数冲突，请先在原理图修改后重新预览。{preview.conflicts.map(text => <p key={text}>{text}</p>)}</div>}
  </section>;
}

function showDialog(dialog: HTMLDialogElement | null) { dialog?.showModal(); }

export function ExtractionDialog({ result, project, wavelengths, target, openChip, onSaved, close }: Props & { close: (message?: string) => void }) {
  const { config } = result;
  const [name, setName] = useState(`${config.name}-model`.slice(0, 128));
  const [version, setVersion] = useState("1.0.0");
  const [id, setId] = useState(() => `model-${project.projectId.replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 64));
  const [sampleText, setSampleText] = useState(() => (wavelengths ?? [...new Set(result.cases.map(item => item.wavelength))]).join(", "));
  const [mapping, setMapping] = useState(() => suggestedMapping(config));
  const [mergeVersion, setMergeVersion] = useState('');
  const [chooseChip, setChooseChip] = useState(!target);
  const [jobs, setJobs] = useState<ChipExtraction[]>([]);
  const [historyError, setHistoryError] = useState('');
  const [job, setJob] = useState<ChipExtraction>();
  const [info, setInfo] = useState<ChipExtractionPreflight>();
  const [requestId, setRequestId] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const mounted = useRef(true);
  const [saved, setSaved] = useState<ChipLibraryEntry>();
  const [impact, setImpact] = useState<ChipModelChangePreview>();
  const [change, setChange] = useState<ChipModelChange>();
  const [pending, setPending] = useState<{ id: string; retest: boolean }>();
  const [projects, setProjects] = useState<Summary[]>();
  const [destination, setDestination] = useState<Summary>();
  const [chipName, setChipName] = useState('');
  const [createId, setCreateId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const samples = validateExtraction(config.ports, mapping, sampleText, id.trim());
  const reason = typeof samples === "string" ? samples : !name.trim() || !version.trim() ? "请填写模型名称和版本。" : mergeVersion && mergeVersion === version.trim() ? '补采样请使用新的发布版本。' : '';
  const request: ChipExtractionRequest = {
    deviceProjectId: project.projectId, revision: project.revision, taskId: result.taskId, structureVersion: result.structure.version,
    id: id.trim(), name: name.trim(), version: version.trim(), portMap: mapping, wavelengths: typeof samples === 'string' ? [] : samples,
    chipProjectId: target?.projectId ?? '', chipRevision: target?.revision ?? 0, mergeVersion,
  };
  const running = job?.status === 'queued' || job?.status === 'running';
  const attempt = change?.attempts[0];
  const status = saved ? `模型 ${saved.name} · ${saved.version} 已入库${change ? `，已应用到 r${change.revision}` : ""}${attempt ? `，${attemptStatus[attempt.status]} ${attempt.reason}` : ""}` : undefined;
  const failures = z.array(z.string()).safeParse(job?.evidence.failures).data ?? [];
  let preview: ReturnType<typeof previewExtraction> | undefined;
  let previewError = '';
  if (job?.status === 'complete') {
    try {
      if (!job.entry || !job.previewDigest || !sameData(job.request, request) || (info && info.digest !== job.digest)) throw new Error('预览与当前来源或提取条件不一致，请重新预检。');
      preview = previewExtraction(request, job.entry, info?.wavelengths);
    } catch (cause) { previewError = message(cause); }
  }

  useEffect(() => {
    mounted.current = true;
    const ctrl = new AbortController();
    models.jobs(project.projectId, project.revision, ctrl.signal).then(list => {
      if (!ctrl.signal.aborted) setJobs(current => current.length ? current : list);
    }, cause => { if (!ctrl.signal.aborted) setHistoryError(message(cause)); });
    return () => { mounted.current = false; ctrl.abort(); };
  }, [project.projectId, project.revision]);

  useEffect(() => {
    if (!running || !job || busy || error) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const next = await models.job(job.taskId, ctrl.signal);
        if (!ctrl.signal.aborted && !lock.current) setJob(next);
      } catch (cause) { if (!ctrl.signal.aborted && !lock.current) setError(message(cause)); }
    }, 900);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [job, running, busy, error]);

  function resetPreview() {
    setInfo(undefined);
    setRequestId('');
    setJob(undefined);
    setConfirmed(false);
    setError('');
  }
  async function perform(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(message(cause)); }
    finally { lock.current = false; setBusy(false); }
  }
  function reopen(tid: string) {
    return perform(async () => {
      const next = await models.job(tid);
      const body = next.request;
      if (body.deviceProjectId !== project.projectId || body.revision !== project.revision || body.taskId !== result.taskId || body.structureVersion !== result.structure.version) throw new Error('提取任务与当前器件修订不一致。');
      resetPreview();
      setName(body.name); setId(body.id); setVersion(body.version); setMergeVersion(body.mergeVersion);
      setMapping(body.portMap); setSampleText(body.wavelengths.join(', ')); setJob(next);
      if (next.status === 'published' && next.entry) setSaved(next.entry);
    });
  }
  function start() {
    if (!info || info.issues.length || info.missing.length || reason) return;
    return perform(async () => {
      const key = requestId || crypto.randomUUID();
      setRequestId(key);
      const next = await models.start({ request, digest: info.digest, requestId: key });
      setJobs(list => [next, ...list.filter(item => item.taskId !== next.taskId)]);
      setJob(next);
      setRequestId('');
    });
  }
  async function replacement(entry: ChipLibraryEntry) {
    if (!target) return;
    setImpact(undefined);
    setImpact(await chips.preview(target.projectId, {
      expectedRevision: target.revision, operation: 'replace', scope: 'current', path: target.path,
      baselineId: target.baselineId ?? '', modelId: entry.id, version: entry.version,
    }));
  }
  function publish(replace: boolean) {
    if (!job || !preview || !confirmed || saved) return;
    return perform(async () => {
      const entry = await models.publish(job.taskId, job.previewDigest);
      if (!mounted.current) return;
      setSaved(entry);
      setJobs(list => [{ ...job, entry, status: 'published' }, ...list.filter(item => item.taskId !== job.taskId)]);
      onSaved?.();
      if (replace) await replacement(entry);
      else if (target) close(`模型 ${entry.name} · ${entry.version} 已入库。`);
    });
  }
  function apply(retest: boolean) {
    const pid = destination?.projectId ?? target?.projectId;
    if (!pid || !impact || impact.conflicts.length || impact.missing.length || (retest && !impact.canRetest)) return;
    return perform(async () => {
      const operation = pending ?? { id: crypto.randomUUID(), retest };
      setPending(operation);
      const next = change ? await chips.retest(pid, change.changeId, 'fixed', operation.id) : await chips.commit(pid, impact, operation.retest, operation.id);
      setChange(next);
      setPending(undefined);
      if (mounted.current && destination && openChip) {
        await openChip(pid, next.revision, impact.instanceId);
        close(status);
      }
    });
  }
  function dismiss() {
    if (busy) return;
    if (change && target && !chooseChip) return perform(async () => { await target.open(change.revision); close(status); });
    if (change && openChip) return perform(async () => { await openChip(change.projectId, change.revision, change.preview.instanceId); close(status); });
    close(pending ? `${status}，芯片提交结果待确认，请查看变更历史。` : status);
  }
  const history = job ? [job, ...jobs.filter(item => item.taskId !== job.taskId)] : jobs;
  const versions = [...new Set(history.filter(item => item.status === 'published' && item.request.id === id.trim()).map(item => item.request.version))];
  const blocked = busy || !!impact?.conflicts.length || !!impact?.missing.length;
  return <dialog ref={showDialog} aria-label="提取器件模型" onCancel={event => { event.preventDefault(); dismiss(); }}
    className="m-auto max-h-[90dvh] w-[min(48rem,94vw)] space-y-3 overflow-auto rounded-lg border bg-card p-4 text-xs text-foreground shadow-xl backdrop:bg-black/50">
    <h3 className="text-sm font-medium text-heading">提取器件模型 · r{project.revision}</h3>
    {saved ? <>
      <p role="status">{status}</p>
      {target && openChip && !change && !pending && <Button disabled={busy} variant="secondary" onClick={() => {
        setChooseChip(!chooseChip); setDestination(undefined); setImpact(undefined); setError('');
      }}>{chooseChip ? '返回来源实例替换' : '选择其他芯片'}</Button>}
      {chooseChip && openChip && !change && !pending && <fieldset className="space-y-3 min-w-0" disabled={busy}>
        <div className="flex gap-2 items-end"><label className="flex-1">新芯片名称<Input maxLength={128} placeholder={saved.name} value={chipName} onChange={e => { setChipName(e.target.value); setCreateId(''); }}/></label>
          <Button onClick={() => perform(async () => {
            const key = createId || crypto.randomUUID();
            setCreateId(key);
            const snap = await chips.fromModel(saved, chipName.trim() || saved.name, key);
            if (!mounted.current) return;
            const design = snap.config.design;
            await openChip(snap.projectId, snap.revision, design.circuits.find(c => c.id === design.root)?.instances[0]?.id ?? '');
            close(status);
          })}>用此模型新建芯片</Button></div>
        <div className="flex flex-wrap items-center gap-2"><Button variant="secondary" onClick={() => perform(async () => {
          setImpact(undefined); setDestination(undefined); setProjects(await chips.list());
        })}>{projects ? '刷新工程' : '选择已有工程放置'}</Button>
        {projects && (projects.length ? <select className="max-w-64 rounded border bg-card p-2" aria-label="选择芯片工程" value={destination?.projectId ?? ''} onChange={e => {
          setDestination(projects.find(p => p.projectId === e.target.value)); setImpact(undefined); setError('');
        }}><option value="">选择芯片工程</option>{projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name} · r{p.revision}</option>)}</select> : <p>没有可选芯片工程</p>)}
        {destination && <Button onClick={() => perform(async () => {
          setImpact(undefined);
          setImpact(await chips.preview(destination.projectId, { operation: 'place', expectedRevision: destination.revision, modelId: saved.id, version: saved.version, path: '' }));
        })}>预览放置</Button>}</div>
      </fieldset>}
      {impact && <ReplacementPreview preview={impact} />}
      {destination && impact && <p>将在顶层放置 {impact.instanceId}。请接线或引出端口后再运行。</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {!change && <Button variant="secondary" disabled={busy} onClick={dismiss}>{pending ? '关闭' : '仅入库'}</Button>}
        {!change && !pending && <Button variant="secondary" disabled={busy} onClick={() => {
          resetPreview(); setSaved(undefined); setImpact(undefined); setDestination(undefined); setCreateId('');
          setMergeVersion(saved.version); setVersion(''); setChooseChip(!target);
          const missing = impact?.missing ?? [];
          setSampleText([...new Set([...Object.keys(saved.model.samples).map(Number), ...missing])].sort((a,b) => a-b).join(', '));
        }}>补采样并发布新版本</Button>}
        {pending && !change && <Button variant="secondary" disabled={busy} onClick={() => {
          if (!window.confirm('提交可能已成功，请先核对芯片变更历史。确定放弃本次请求的重试？')) return;
          setPending(undefined); setImpact(undefined); setDestination(undefined); setProjects(undefined); setError('');
        }}>放弃重试并重新选择</Button>}
        {pending ? <Button disabled={busy} onClick={() => apply(pending.retest)}>重试提交</Button> : change ? <>
          {attempt && ['failed', 'interrupted', 'cancelled'].includes(attempt.status) && <Button disabled={busy} onClick={() => apply(true)}>仅重试复测</Button>}
          {attempt && ['queued', 'running', 'cancelling'].includes(attempt.status) && <Button disabled={busy} onClick={() => perform(async () => setChange(await chips.detail(change.projectId, change.changeId)))}>刷新复测状态</Button>}
        </> : target && !chooseChip ? <>
          <Button variant="secondary" disabled={busy} onClick={() => perform(() => replacement(saved))}>{impact ? '重新预览' : error ? '重试预览' : '预览替换'}</Button>
          {impact && <><Button disabled={blocked} onClick={() => apply(false)}>仅替换</Button>
            {target.baselineId && <Button disabled={blocked || !impact.canRetest} onClick={() => apply(true)}>替换并复测</Button>}</>}
        </> : impact && <Button disabled={blocked} onClick={() => apply(false)}>确认放置</Button>}
        {change && <Button disabled={busy} onClick={dismiss}>返回芯片 r{change.revision}</Button>}
      </div>
    </> : <>
      <div className="flex items-center gap-2">
        <select className="min-w-0 flex-1 rounded border bg-card p-2" aria-label="提取任务历史" disabled={busy} value="" onChange={e => { if (e.target.value) void reopen(e.target.value); }}>
          <option value="">重开提取任务（{history.length}）</option>
          {history.map(item => <option key={item.taskId} value={item.taskId}>{item.request.name} · {item.request.version} · {taskStatus[item.status]} · {item.taskId.slice(0, 8)}</option>)}
        </select>
        <Button variant="secondary" disabled={busy} onClick={() => perform(async () => { setJobs(await models.jobs(project.projectId, project.revision)); setHistoryError(''); })}>刷新任务</Button>
      </div>
      {historyError && <p className="text-warning">任务历史读取失败。{historyError}</p>}
      <fieldset disabled={busy || running} onChange={resetPreview} className="min-w-0 space-y-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label>模型名称<Input maxLength={128} value={name} onChange={event => setName(event.target.value)} aria-label="模型名称" /></label>
          <label>库 ID<Input maxLength={64} value={id} onChange={event => { setId(event.target.value); setMergeVersion(''); }} aria-label="库 ID" /></label>
          <label>发布版本<Input maxLength={128} value={version} onChange={event => setVersion(event.target.value)} aria-label="模型版本" /></label>
          <label>合并旧版本采样（选填）<Input list="extraction-versions" placeholder="同一库 ID 的旧版本号" maxLength={128} value={mergeVersion} onChange={e => setMergeVersion(e.target.value.trim())}/></label>
          <datalist id="extraction-versions">{versions.map(v => <option key={v} value={v}/>)}</datalist>
          <label className="sm:col-span-2">采样波长（nm）<Input value={sampleText} onChange={event => setSampleText(event.target.value)} aria-label="采样波长" /></label>
        </div>
        <h4 className="font-medium text-heading">端口映射 · 左入右出 TE0 · {targets(config.ports, 'left').length} 输入 × {targets(config.ports, 'right').length} 输出</h4>
        {reversedCoupler(config.ports) && <p className="text-muted-foreground">2×2 定向耦合器的输出沿纵向反向编号，IN1 与 OUT2 同高，IN2 与 OUT1 同高，以保持电路交叉耦合的 +i 相位约定。建议保留原编号。</p>}
        <div className="grid gap-2 sm:grid-cols-2">{[...config.ports].sort((a, b) => a.side.localeCompare(b.side) || a.id.localeCompare(b.id)).map(port =>
          <label key={port.id}>{port.id}（{port.centerNm} nm）
            <select className="ml-2 rounded-md border bg-card p-1" aria-label={`${port.id} 映射`} value={mapping[port.id]} onChange={event => setMapping({ ...mapping, [port.id]: event.target.value })}>
              {targets(config.ports, port.side).map(channel => <option key={channel}>{channel}</option>)}
            </select>
          </label>)}</div>
      </fieldset>
      {target && <p>来源芯片 r{target.revision} · 实例 {target.path} · {target.baselineId ? '可按来源基线复测。' : '未选择基线，仅可替换。'}</p>}
      {info && <Preflight info={info}/>}
      {!!info?.missing.length && <Button variant="secondary" disabled={busy} onClick={() => { setSampleText([...new Set([...info.wavelengths, ...info.missing])].sort((a,b) => a-b).join(', ')); resetPreview(); }}>补齐来源缺样 {info.missing.join('、')} nm</Button>}
      {job && <section className="space-y-1">
        <p role="status">{taskStatus[job.status]} · {job.done}/{job.total} · {job.stage} · {job.taskId.slice(0, 8)}</p>
        {running && <progress className="w-full" value={job.done} max={job.total}/>}
        {job.reason && <p role="alert" className="text-destructive">{job.reason}</p>}
        {failures.map(text => <p key={text} className="text-destructive">{text}</p>)}
      </section>}
      {preview && <><CalibrationPreview preview={preview} />
        <label className="flex items-center gap-2"><input type="checkbox" disabled={busy} checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我已确认端口映射和校准结果，同意发布此版本</label></>}
      {(reason || previewError) && <p role="alert" className="text-destructive">{reason || previewError}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={dismiss}>{running ? '关闭并后台运行' : '关闭'}</Button>
        {running ? <>
          {error && <Button disabled={busy} onClick={() => reopen(job.taskId)}>重试读取</Button>}
          <Button disabled={busy} onClick={() => perform(async () => setJob(await models.cancel(job.taskId)))}>取消提取</Button>
        </> : <>
          <Button variant={info || job ? 'secondary' : 'default'} disabled={busy || !!reason} onClick={() => perform(async () => { resetPreview(); setInfo(await models.preflight(request)); })}>{job || info ? '重新预检' : '提取预检'}</Button>
          {info && !job && <Button disabled={busy || !!reason || !!info.issues.length || !!info.missing.length} onClick={start}>{requestId ? '重试提交' : '开始提取'}</Button>}
          {preview && <><Button disabled={busy || !confirmed} onClick={() => publish(false)}>{target ? '仅入库' : '发布模型'}</Button>
            {target && <Button disabled={busy || !confirmed} onClick={() => publish(true)}>入库并预览替换</Button>}</>}
        </>}
      </div>
    </>}
    {error && <p role="alert" className="text-destructive">{pending ? '提交结果待确认，请重试同一请求。' : ''}{error}</p>}
  </dialog>;
}

export function Extraction({ref, ...props}: Props & {ref?: Ref<() => void>}) {
  const { project, result, target } = props;
  const reason = extractionReason(props);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  useImperativeHandle(ref, () => () => {
    if (reason) throw new Error(reason);
    setMessage('');
    setOpen(true);
  }, [reason]);
  return <section className="flex flex-wrap items-center gap-2 text-xs" data-testid="extraction">
    <Button type="button" size="sm" disabled={!!reason} onClick={() => { setMessage(""); setOpen(true); }}>提取为模型</Button>
    {reason ? <p role="alert" className="text-destructive">{reason}</p> : message && <p role="status">{message}</p>}
    {open && !reason && <ExtractionDialog key={JSON.stringify([project.projectId, project.revision, result.taskId, result.structure.version, props.wavelengths, target])} {...props} close={status => { setMessage(status ?? ""); setOpen(false); }} />}
  </section>;
}
