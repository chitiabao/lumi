"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Activity, Download, FolderOpen, History, Layers, Pause, Play, Plus, SlidersHorizontal, Square, Target, Upload, Waypoints, Waves, Workflow } from "lucide-react";
import { WorkbenchShell, useWorkbenchPanels } from "@/components/workbench/shell";
import { useWorkspace, workspaceUrl } from "@/components/workbench/workspace";
import { chips } from '@/lib/api/chip';
import { modelPaths, testWavelengths } from '@/features/chip/models';
import { download as downloadArchive } from '@/features/chip/session';
import type { ChipSnapshot } from '@/lib/contracts/generated';
import { Button } from "@/components/ui/button";
import { AssistantPanel } from "@/features/assistant/assistant-panel";
import { deviceSchema, caseSchema, modeLabels } from "@/lib/contracts/device";
import type { DeviceConfig, DeviceResult, DeviceSnapshot, DeviceTestResult, OperatingCase } from "@/lib/contracts/generated";
import { compactCase, compactResult, withoutMasks, type DeviceProject as AssistantProject } from "@/lib/ai/device";
import type { ProjectAction } from "@/lib/ai/project";
import { useDiscard, useUnloadGuard } from "@/components/workbench/discard";
import { useWorkspaceGuard, useProjectStatus } from "@/components/workbench/workspace";
import { useWizard } from '@/features/templates/wizard';
import { Library } from '@/components/workbench/library';
import { detail } from '@/features/templates/catalog';
import { findDraft } from '@/features/templates/drafts';
import { Guide } from '@/features/templates/guide';
import { getHealth } from "@/lib/api/live";
import { canSolve, checkDevice, Resources, riskLabel } from "./estimate";
import { cancelDevice, getDeviceResult, runDevice, testDevice } from "@/lib/api/device";
import { shortVersion } from "@/lib/utils";
import { DeviceCanvas } from "./canvas";
import { CaseEditor, DeviceEditor } from "./editor";
import { DeviceResults } from "./results";
import { Extraction, extractionReason } from "./extraction";
import { devices, type DeviceProject } from '@/lib/api/projects';
import { followGrid, maskConflict, MeshEditor, parseGrid, type GridEdit } from "./mesh";
import type { EstimateResponse } from "@/lib/contracts/generated";
import "./studio.css";

const sections = {
  library: ["器件库", FolderOpen], setup: ["设置", SlidersHorizontal], ports: ["端口", Waypoints], guides: ["波导", Workflow],
  cases: ["工况", Waves], goals: ["目标", Target], history: ["版本", History],
} as const;
type Section = keyof typeof sections;
const statuses = { queued: "排队中", running: "计算中", cancelling: "取消中", complete: "读取结果", failed: "计算失败", cancelled: "已取消" };
function message(e: unknown) {
  return e instanceof Error ? e.message : "操作失败，请重试。";
}

type ReplayAssistant = (view: {
  id: string; index: number; select: (id: string, index: number) => void; close: () => void;
}) => React.ReactNode;

export function DeviceStudio({ replay, replayAssistant }: { replay?: DeviceResult; replayAssistant?: ReplayAssistant }) {
  if (replay) return <DeviceWorkspace key={replay.taskId} replay={replay} replayAssistant={replayAssistant} project={{
    projectId: replay.taskId, revision: 1, designVersion: 1, config: replay.config,
  }} />;
  return <LiveDeviceStudio />;
}

function LiveDeviceStudio() {
  const workspace = useWorkspace();
  const [initial] = useState(workspace);
  const [data, setData] = useState<{ project: DeviceProject; result?: DeviceResult; chip?:ChipSnapshot }>();
  const [failure, setFailure] = useState('');
  useEffect(() => {
    const ctrl = new AbortController();
    async function load() {
      const {id,revision,origin} = initial;
      const draft = findDraft(id);
      const preset = draft && 'guides' in draft ? draft : undefined;
      const project = id === 'new' || preset ? undefined : await devices.open(id, revision);
      const chip = origin ? await chips.open(origin.id, origin.revision) : undefined;
      const config = deviceSchema.parse(project?.config ?? preset ?? (await detail('geometry', ctrl.signal)).config);
      const result = project?.taskId && project.structureVersion ? await getDeviceResult(project.taskId, project.structureVersion, ctrl.signal) : undefined;
      const snapshot = project ?? {projectId: 'new', revision: 1, designVersion: 1, config};
      if (!ctrl.signal.aborted) setData({ project: snapshot, result, chip });
    }
    load().catch(e => { if (!ctrl.signal.aborted) setFailure(message(e)); });
    return () => ctrl.abort();
  }, [initial]);
  if (!data) return <>{workspace.bench?.tabs}<main className="grid min-h-[80dvh] place-content-center gap-4">{failure || '正在读取器件工程…'}<button onClick={() => workspace.navigate('/')}>返回工程中心</button></main></>;
  return <DeviceWorkspace project={data.project} example={data.result} chip={data.chip}/>;
}

function DeviceWorkspace({project: initialProject, replay, replayAssistant, example = replay, chip}: {project:DeviceProject; example?:DeviceResult; chip?:ChipSnapshot; replay?:DeviceResult; replayAssistant?:ReplayAssistant}) {
  const initial = initialProject.config;
  const [project, setProject] = useState(initialProject);
  const {show,wizard} = useWizard();
  const workspace = useWorkspace();
  const panels = useWorkbenchPanels();
  const showGuide = workspace.bench?.onGuide;
  const [panel, setPanel] = useState<Section>(replay ? 'ports' : 'guides');
  const [draft, setDraft] = useState<DeviceConfig>(initial);
  const [revision, setRevision] = useState(replay?.configVersion ?? 1);
  const [grid, setGrid] = useState<GridEdit>({ mode: "custom", text: String(initial.gridNm) });
  const [rollback, setRollback] = useState<{ config: DeviceConfig; grid: GridEdit }>();
  const [response, setResponse] = useState<EstimateResponse>();
  const [checkError, setCheckError] = useState("");
  const [refreshId, setRefreshId] = useState(0);
  const conflict = maskConflict(draft);
  const gridNm = parseGrid(grid.text);
  const [edited, setEdited] = useState(false);
  const [error, setError] = useState("");
  const [revisions,setRevisions]=useState<Awaited<ReturnType<typeof devices.history>>>([]);
  useEffect(()=>{
    if(replay || project.projectId==='new')return;
    let active=true;
    devices.history(project.projectId).then(items=>{if(active)setRevisions(items)},e=>{if(active)setError(message(e))});
    return ()=>{active=false};
  },[project,replay]);
  const [online, setOnline] = useState(false);
  const [connection, setConnection] = useState(0);
  const [networkError, setNetworkError] = useState("");
  const [history, setHistory] = useState<DeviceResult[]>(example ? [example] : []);
  const [result, setResult] = useState<DeviceResult | undefined>(example);
  const [snapshot, setSnapshot] = useState<DeviceSnapshot>();
  const [selected, setSelected] = useState(replay ? "10" : "");
  const last = replay ? replay.curve.length - 1 : 0;
  const [index, setIndex] = useState(last);
  const [playing, setPlaying] = useState(false);
  const frame = replay?.curve[index];
  const historical = replay && index !== last;
  useEffect(() => {
    if (!playing || workspace.bench?.active === false) return;
    const timer = window.setTimeout(() => {
      setIndex(index + 1);
      if (index + 1 === last) setPlaying(false);
    }, 850);
    return () => window.clearTimeout(timer);
  }, [playing, index, last, workspace.bench?.active]);
  function seek(next: number) {
    setPlaying(false);
    setIndex(next);
  }
  const [conditions, setConditions] = useState<OperatingCase>();
  const [test, setTest] = useState<DeviceTestResult>();
  const [job, setJob] = useState<"solve" | "test" | "example" | "import">();
  const operation = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const extract = useRef<() => void>(null);
  const busy = !!job;
  useProjectStatus(draft.name, edited, busy);
  useUnloadGuard(edited || busy);
  const solving = job === "solve";
  const active = solving ? snapshot : undefined;
  const estimate = online && response?.configVersion === revision ? response : undefined;
  const failure = networkError || checkError;
  const selectedPreset = estimate?.presets.find(option => option.preset === grid.mode);
  const presetInvalid = estimate && grid.mode !== "custom" && (!selectedPreset || selectedPreset.error || selectedPreset.gridNm !== gridNm);
  const risk = failure ? "未检测" : presetInvalid ? "档位不可用" : riskLabel(estimate);
  const ready = canSolve(estimate) && !failure && !presetInvalid && gridNm === estimate?.gridNm;
  function refresh() {
    setResponse(undefined);
    setCheckError("");
    setError("");
    if (!online) setConnection(n => n+1);
    else setRefreshId(n => n+1);
  }
  const config = result?.config ?? draft;
  const current = config.cases.find(c => c.id === selected) ?? config.cases[0];
  const visible = historical ? undefined : conditions ? test?.result : result?.cases.find(c => c.id === current.id);
  const validation = useMemo(() => deviceSchema.safeParse(gridNm === null ? { ...draft, gridNm } : draft), [draft, gridNm]);
  const testValidation = useMemo(() => caseSchema.safeParse(conditions), [conditions]);
  const issue = (conditions ? testValidation : validation).error?.issues[0];
  const warning = gridNm === null ? "gridNm · 网格间距须为 10–100 nm 的整数" : issue ? `${issue.path.join(".")} · ${issue.message}` : "";
  const { confirmDiscard, discardDialog } = useDiscard(edited, async () => {
    if (!validation.success) throw new Error(warning);
    await devices.save({...validation.data,name:validation.data.name+' 副本'});
  });
  useWorkspaceGuard(async () => !busy && await confirmDiscard(), edited || busy);
  const summary = useMemo(() => result ? compactResult(result) : null, [result]);
  const assistantProject: AssistantProject = {
    projectId: project.projectId, revision: project.revision,
    canExtract: !replay && !!result && !conditions && !busy && !edited && !extractionReason({result,project}),
    origin: workspace.origin && {projectId:workspace.origin.id,revision:workspace.origin.revision,selection:workspace.origin.selection},
    device: "photonic-v1", mode: conditions ? "test" : "design", available: online,
    configVersion: revision, config: validation.success ? withoutMasks(validation.data) : null,
    masks: [draft.initialMask && "初始密度", draft.topologyMask && "拓扑区域"].filter((m): m is string => !!m),
    errors: warning ? { config: warning } : {},
    task: { id: active?.taskId ?? result?.taskId, status: active?.status === "complete" ? "loading" : active?.status ?? (busy ? "submitting" : result ? "complete" : "idle"),
      iteration: active?.iteration ?? result?.config.iterations ?? 0, total: config.iterations ?? 0 },
    result: summary, testPending: job === "test", testDraft: testValidation.data ?? null,
    test: useMemo(() => test ? compactCase(test.result) : null, [test]),
  };
  useEffect(() => {
    if (replay) return;
    const controller = new AbortController();
    void getHealth(controller.signal).then(() => {
      if (!controller.signal.aborted) { setOnline(true); setNetworkError(""); }
    }, e => { if (!controller.signal.aborted) { setOnline(false); setNetworkError(message(e)); } });
    return () => controller.abort();
  }, [connection, replay]);
  useEffect(() => () => operation.current?.abort(), []);

  function open(section: Section) {
    setPanel(section);
    panels.showInspector();
  }
  function edit(next: DeviceConfig, dirty = true, choice: GridEdit = grid) {
    const preserve = maskConflict(next) || (parseGrid(choice.text) === null && (next.initialMask || next.topologyMask));
    setRollback(preserve ? rollback ?? { config: draft, grid } : undefined);
    setCheckError("");
    setGrid(choice);
    setDraft(next);
    setRevision(n => n+1);
    setEdited(dirty);
    setResult(undefined);
    setSnapshot(undefined);
    setTest(undefined);
    setConditions(undefined);
    setError("");
  }
  function changeGrid(choice: GridEdit) {
    edit({ ...draft, gridNm: parseGrid(choice.text) ?? rollback?.config.gridNm ?? draft.gridNm }, true, choice);
  }
  const receiveEstimate = useEffectEvent((data: EstimateResponse) => {
    if (revision !== data.configVersion || busy || conditions) return;
    setCheckError("");
    const choice = result ? grid : followGrid(grid, data.presets);
    if (choice !== grid) edit({ ...draft, gridNm: Number(choice.text) }, edited, choice);
    else setResponse(data);
  });
  useEffect(() => {
    if (replay || !online || busy || conditions) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void checkDevice(draft, gridNm, revision, controller.signal)
        .then(data => { if (!controller.signal.aborted) receiveEstimate(data); })
        .catch(e => {
          if (controller.signal.aborted) return;
          setCheckError(message(e));
          setResponse(undefined);
        });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [draft, revision, gridNm, online, busy, conditions, refreshId, replay]);
  function replace(next: DeviceConfig, dirty = false, blank = false) {
    edit(next, dirty, { mode: blank ? "standard" : "custom", text: String(next.gridNm) });
  }
  function display(data: DeviceResult) {
    setGrid({ mode: "custom", text: String(data.config.gridNm) });
    setResult(data);
    setEdited(false);
    setSelected(data.config.cases[0].id);
    setHistory(list => [data, ...list.filter(item => item.taskId !== data.taskId)]);
    setSnapshot(undefined);
    setConditions(undefined);
    setTest(undefined);
  }
  async function restore(data: DeviceResult) {
    if (!await confirmDiscard()) return;
    replace(data.config);
    display(data);
    setEdited(project.taskId!==data.taskId);
    if (panels.small) panels.hideInspector();
  }
  function apply() {
    if (!result) return;
    const { config, structure } = result;
    const next = { ...config, guides: structure.guides };
    if (config.mode === "topology" || config.mode === "joint") {
      next.initialMask = { ...structure.mask, values: structure.mask.values.map(n => Math.max(config.densityLower ?? 0, Math.min(config.densityUpper ?? 1, n))) };
    }
    replace(next, true);
    open(config.variables?.length ? "guides" : "setup");
  }
  function startTest(next: OperatingCase | undefined) {
    setConditions(next);
    setError("");
    setTest(undefined);
  }
  async function perform(kind: NonNullable<typeof job>, action: (signal: AbortSignal) => Promise<object>) {
    if (operation.current) throw new Error("工作台正在计算。");
    const controller = new AbortController();
    operation.current = controller;
    setJob(kind);
    setError("");
    try {
      return await action(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) setError(message(e));
      throw e;
    } finally {
      operation.current = null;
      setJob(undefined);
    }
  }
  function solve() {
    return perform("solve", async signal => {
      if (!online || !validation.success || conditions || !ready) throw new Error(`配置 #${revision} · ${risk}，请检查参数和资源预检。`);
      const latest = await checkDevice(validation.data, gridNm, revision, signal).catch(e => {
        setResponse(undefined);
        setCheckError(message(e));
        throw e;
      });
      setResponse(latest);
      if (!canSolve(latest) || riskLabel(latest) !== risk || (grid.mode !== "custom" &&
        !latest.presets.some(o => o.preset === grid.mode && !o.error && o.gridNm === gridNm))) {
        throw new Error(`运行前复检 · ${riskLabel(latest)}。请查看最新判定后再运行。${latest.decision?.reasons.join(" ") ?? ""}`);
      }
      setResult(undefined);
      setSnapshot(undefined);
      const data = await runDevice({ requestId: crypto.randomUUID(), configVersion: revision, config: validation.data }, signal, setSnapshot);
      display(data);
      setEdited(true);
      await persist(data.config,data);
      return compactResult(data);
    });
  }
  async function cancel() {
    if (!active || !operation.current) throw new Error("没有可取消的任务。");
    const frame = await cancelDevice(active.taskId, operation.current.signal);
    setSnapshot(frame);
    return { status: frame.status };
  }
  function retest(next: OperatingCase) {
    return perform("test", async signal => {
      if (!result) throw new Error("没有可复测的结构。");
      startTest(next);
      const data = await testDevice({ format: "photonic-v1", sequence: ++sequence.current, structureVersion: result.structure.version, conditions: next }, signal);
      setTest(data);
      return { version: data.structureVersion, source: data.source, ...compactCase(data.result) };
    });
  }
  async function importFile(file: File) {
    if (!await confirmDiscard()) return;
    void perform("import", async () => {
      const json = JSON.parse(await file.text());
      if(json?.format==='lumi-device-archive/1'){
        const saved=await devices.import(json);
        await workspace.navigate(workspaceUrl({kind:'device',id:saved.projectId,revision:saved.revision,selection:''}),true);
        return saved;
      }
      const data = deviceSchema.safeParse(json?.config ?? json);
      if (!data.success) {
        const problem = data.error.issues[0];
        throw new Error(`导入失败 · ${problem.path.join(".")} ${problem.message}`);
      }
      replace(data.data, true);
      setSelected("");
      open("setup");
      return {};
    }).catch(() => {});
  }
  function committed(saved:DeviceProject){
    setProject(saved);
    setEdited(false);
    workspace.sync(saved.projectId,saved.revision);
  }
  async function persist(next:DeviceConfig, record?:DeviceResult) {
    const saved=await devices.save(next,record,project.projectId==='new'?undefined:project);
    committed(saved);
    return saved;
  }
  async function restoreRevision(from:number){
    if(!await confirmDiscard())return;
    await perform('import',async signal=>{
      const target=await devices.open(project.projectId,from);
      const record=target.taskId&&target.structureVersion?await getDeviceResult(target.taskId,target.structureVersion,signal):undefined;
      const saved=await devices.restore(project,from);
      replace(saved.config);
      if(record)display(record);
      committed(saved);
      return saved;
    }).catch(()=>{});
  }
  const origin=workspace.origin;
  const instance=chip&&modelPaths(chip.config).find(item=>item.path===origin?.selection);
  const target = chip && origin && instance ? {
    projectId: chip.projectId, revision: chip.revision, path: origin.selection, baselineId: origin.baselineId,
    open: (revision: number) => workspace.navigate(workspaceUrl({...origin, revision}), true),
  } : undefined;
  function download() {
    if (!validation.success) return;
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([JSON.stringify(validation.data,null,2)], { type: "application/json" }));
    a.href = url;
    a.download = `${draft.name}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // 等待 React 提交新快照，确保模型下一步读取本次操作的结果。
  const commit = useRef<(() => void) | null>(null);
  const [actionId, setActionId] = useState(0);
  useLayoutEffect(() => { commit.current?.(); commit.current = null; }, [actionId]);
  async function execute(action: ProjectAction) {
    if (replay && action.name !== "inspect_case") throw new Error("预计算回放仅支持查看工况。");
    let output: object;
    if (action.name === "cancel_optimization" && active?.taskId === action.taskId) return cancel();
    if (operation.current) throw new Error("工作台正在处理其他操作。");
    switch (action.name) {
      case "configure_device": {
        const next = action.replace ? action.next : { ...draft, ...action.next };
        if (action.replace && !await confirmDiscard()) throw new Error("已保留当前草稿及其掩膜。");
        if (action.replace && !edited && (draft.initialMask || draft.topologyMask) && !window.confirm("使用新模板将清除当前掩膜，确认替换？")) throw new Error("已保留当前掩膜。");
        const mismatch = maskConflict(next);
        if (mismatch && !window.confirm(`${mismatch.message}确认清除不兼容掩膜并应用？`)) throw new Error("已保留原网格及掩膜。");
        const updated = deviceSchema.parse(mismatch?.next ?? next);
        if (action.gridSpecified || action.replace) replace(updated, true, action.blank && !action.gridSpecified);
        else edit(updated);
        setPanel(next.variables?.length ? "guides" : "goals");
        output = { changes: action.changes, configVersion: revision+1 };
        break;
      }
      case 'extract_model':
        if (!extract.current) throw new Error('请先保存当前求解结果。');
        extract.current();
        return {opened:true, saved:false};
      case "solve_device": output = await solve(); break;
      case "test_device": output = await retest(action.conditions); break;
      case "inspect_case":
        startTest(undefined);
        setSelected(action.id);
        output = { id: action.id, version: result?.structure.version };
        break;
      default: throw new Error("不适用的操作。");
    }
    await new Promise<void>(resolve => { commit.current = resolve; setActionId(id => id+1); });
    return output;
  }

  const title = conditions ? "固定结构复测" : panel === "guides" ? "波导与变量" : panel === "goals" ? "优化目标" : sections[panel][0];
  const state = solving ? active ? `${statuses[active.status]} ${active.iteration}/${active.total}` : "提交中"
    : job === "test" ? "复测中" : busy ? "读取中" : conditions ? test ? "实时复测" : "固定结构" : result ? result.source === "live" ? "实时求解" : "真实预计算" : "设计草稿";
  const mask = draft.initialMask || draft.topologyMask;
  const power = frame?.cases.find(c => c.id === current.id)?.total;
  const term = frame?.terms.find(t => t.objective.case === current.id);
  const threshold = term?.objective.threshold;
  const viewingCases = replay ? panels.inspector && panel === "cases" : !!conditions;
  return <>
    {discardDialog}{wizard}
    <WorkbenchShell panels={panels} domain="器件" home={() => workspace.navigate('/')}
      project={<>
        <span className="truncate font-semibold text-heading">{draft.name || "未命名"}</span>
        <Button size="icon-sm" variant="ghost" onClick={replay ? showGuide : () => show('geometry')} disabled={busy} aria-label="新建设计" title="新建设计"><Plus /></Button>
      </>}
      mode={<div className="device-switch">
        <button aria-pressed={!viewingCases} disabled={busy} onClick={() => { startTest(undefined); open("setup"); }}><Layers size={14} />器件设计</button>
        <button aria-pressed={viewingCases} title={replay ? "查看预计算工况" : "选用已完成的结构，更改输入后重新计算"} disabled={!result || busy} onClick={() => { if (!replay && !conditions) startTest(current); open("cases"); }}><Activity size={14} />通光测试</button>
      </div>}
      actions={<>
        <Button variant="outline" size="sm" disabled={!!replay||busy||!!conditions||!validation.success||(!edited&&project.projectId!=='new')} onClick={()=>void perform('import',()=>persist(draft,result)).catch(()=>{})}>保存</Button>
        {replay ? <span className="studio-task-status text-accent-foreground">真实预计算</span> : conditions ? <span className="studio-task-status text-muted-foreground" role="status">复测单独检测资源</span> :
          <button className={`text-xs ${ready && risk === "正常" ? "text-success" : "text-warning"}`} title="查看网格与资源预检" onClick={() => open("setup")} aria-live="polite">{risk}</button>}
        <Button size="icon-sm" variant="ghost" title="导出设计配置" aria-label="导出设计配置" disabled={busy || !validation.success} onClick={replay ? showGuide : download}><Download /></Button>
        {replay ? <Button data-run disabled={!last} onClick={() => {
          if (panels.small) panels.hideInspector();
          if (index === last) setIndex(0);
          setPlaying(!playing);
        }}>{playing ? <><Pause />暂停</> : <><Play />回放</>}</Button> : solving ? <Button variant="outline" disabled={!active || !["queued","running"].includes(active.status)} onClick={() => void cancel().catch(e => setError(message(e)))}><Square />取消计算</Button>
          : <Button data-run disabled={!online || busy || !!issue || (!conditions && !ready)} onClick={() => { if (panels.small) panels.hideInspector(); void (conditions ? retest(conditions) : solve()).catch(() => {}); }}><Play />{conditions ? "运行测试" : config.mode === "forward" ? "运行仿真" : "运行优化"}</Button>}
      </>}
      activity={(Object.keys(sections) as Section[]).map(key => {
          const [label,Icon] = sections[key];
          return <button key={key} aria-pressed={panels.inspector && panel === key} disabled={busy && !!conditions} onClick={() => {
            if (panel === key && panels.inspector) return panels.hideInspector();
            if (conditions) startTest(undefined);
            open(key);
          }}><Icon />{label}</button>;
        })}
      title={title}
      detail={<span className="text-xs text-muted-foreground">配置 #{revision}</span>}
      inspector={<>
        {replay && panel === "cases" && <select aria-label="通光测试工况" className="mb-3 w-full" value={current.id} onChange={e => {
          setSelected(e.target.value);
          if (panels.small) panels.hideInspector();
        }}>{config.cases.map(c => <option key={c.id} value={c.id}>{c.id} · {c.wavelength} nm</option>)}</select>}
        <fieldset disabled={busy || (replay && panel !== "library")} className="min-w-0 space-y-3">
            {panels.small && warning && <p className="text-xs text-warning">{warning}</p>}
            {conditions ? <><p className="text-xs text-muted-foreground">结构 {shortVersion(result!.structure.version)} 与 {config.gridNm} nm 网格已固定。仅改变输入条件，复测由后端单独检测资源。</p>
              <select aria-label="复制设计工况" value="" onChange={e => startTest(config.cases[Number(e.target.value)])}><option value="" disabled>从设计工况复制…</option>{config.cases.map((c,i) => <option value={i} key={c.id}>{c.id} · {c.wavelength} nm</option>)}</select>
              <CaseEditor ports={config.ports} value={conditions} onChange={startTest} /></> : panel === "library" ? <Library show={show} importControl={<>
              <input type="file" disabled={!!replay} ref={picker} hidden accept="application/json,.json" onChange={e => { const file = e.target.files?.[0]; if (file) importFile(file); e.target.value = ""; }} />
              <Button variant="outline" className="w-full" onClick={replay ? showGuide : () => picker.current?.click()}><Upload />导入器件 JSON / 归档</Button>
            </>}/> : panel === "history" ? <>
              <Button size="sm" variant="outline" disabled={!validation.success} onClick={()=>void perform('import',async()=>{const copy=await devices.save({...draft,name:draft.name+' 副本'});replace(copy.config);committed(copy);return copy;}).catch(()=>{})}>另存为副本</Button>
              <Button size="sm" variant="outline" disabled={edited||project.projectId==='new'} onClick={()=>devices.archive(project).then(data=>downloadArchive(draft.name+'.lumi.json',data),e=>setError(message(e)))}>导出工程归档</Button>
              {revisions.map(item=><button key={item.revision} className="block" disabled={item.revision===project.revision} onClick={()=>restoreRevision(item.revision)}>恢复 D{item.designVersion} · r{item.revision}</button>)}
              <p className="text-xs text-muted-foreground">本次会话的已完成结构</p>
              {!history.length && <p>暂无已完成结构</p>}
              {history.map(item => <button key={item.taskId} aria-pressed={item === result} className="device-toggle block w-full rounded-md border p-2 text-left hover:bg-hover" onClick={() => restore(item)}>
                {item.config.name} · {shortVersion(item.structure.version)}<span className="block text-xs">{item.source === "live" ? "实时求解" : "真实预计算"} · {modeLabels[item.config.mode]} · {item.config.iterations} 次</span></button>)}
            </> : <>
              {conflict && rollback && <div className="space-y-1 text-xs text-warning"><p>{conflict.message}原掩膜仍保留，暂不可运行。</p>
                <Button size="sm" variant="outline" onClick={() => edit(rollback.config, true, rollback.grid)}>撤销尺寸变更</Button>
                <Button size="sm" variant="outline" disabled={gridNm === null} onClick={() => edit(conflict.next)}>清除冲突掩膜并应用</Button></div>}
              {panel === "setup" && mask && !conflict && <div className="space-y-1 text-xs text-warning"><p>已载入掩膜。拓扑优化会重新投影初始密度。</p>
                {draft.initialMask && <Button variant="outline" size="sm" onClick={() => edit({ ...draft, initialMask: undefined })}>清除初始密度</Button>}
                {draft.topologyMask && <Button variant="outline" size="sm" onClick={() => edit({ ...draft, topologyMask: undefined })}>清除拓扑区域</Button>}</div>}
              <DeviceEditor section={panel} config={draft} onChange={edit} mesh={<>
                <MeshEditor grid={grid} response={estimate} change={changeGrid} />
                {!replay && <Resources data={estimate} failure={failure} refresh={refresh} />}
              </>} />
            </>}
          </fieldset></>}
      inspectorFooter={<div className="border-t px-3 py-2 text-xs text-muted-foreground">{conditions ? "仅改变激励 · 固定结构" : `${draft.ports.length} 端口 · ${draft.cases.length} 工况 · ${draft.variables?.length ?? 0} 几何变量 · ${draft.objectives?.length ?? 0} 目标`}</div>}
      canvas={<>
          {origin&&chip&&<div className="flex items-center gap-2 border-b bg-accent px-3 py-2 text-xs text-accent-foreground"><span className="flex-1">为芯片 {chip.config.name} · r{chip.revision} · 实例 {origin.selection} 设计　{instance?.model.ports.map(p=>p.id).join(' / ')} · {testWavelengths(chip.config).join('、')} nm · {instance?.model.kind==='coupler'?'目标为等比分光':'参考已提取响应'}</span><Button size="sm" variant="outline" onClick={()=>workspace.navigate(workspaceUrl(origin))}>返回芯片</Button></div>}
          <Guide fallback="geometry" locate={target => { if (!busy && !conditions && target in sections) open(target as Section); }}/>
          <div className="flex min-h-10 flex-wrap items-center gap-2 border-b bg-chrome px-3 py-1 text-xs">
            <span className="text-accent-foreground">{conditions ? state : modeLabels[config.mode]}</span>
            {result && <span className="font-mono text-muted-foreground" title={frame?.structure.version ?? result.structure.version}>{shortVersion(frame?.structure.version ?? result.structure.version)}</span>}
            {!conditions && <select className="studio-select" aria-label="画布工况" value={current.id} onChange={e => setSelected(e.target.value)}>{config.cases.map(c => <option key={c.id} value={c.id}>{c.id} · {c.wavelength} nm</option>)}</select>}
            <span className="flex-1" />
            {result && !conditions && result.config.mode !== "forward" && <Button size="sm" variant="outline" disabled={busy} title="载入末轮几何和密度作为新草稿，拓扑密度会再次投影" onClick={replay ? showGuide : apply}>以末轮为初值</Button>}
            {!result && !busy && <button className="text-muted-foreground hover:text-heading" onClick={() => open("library")}>更换模板</button>}
          </div>
          {frame && power != null && threshold != null && term?.decision != null && <div className="shrink-0 space-y-1 border-b bg-panel px-3 py-1 text-xs tabular-nums">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {current.inputs.map(({ port, phaseDeg }, i) => {
                const on = current.id[i] === '1';
                return <button key={port} role="switch" aria-label={`${port} 路`} aria-checked={on}
                  className="rounded border px-2 py-1 aria-checked:bg-wave-selected aria-checked:text-wave-foreground"
                  onClick={() => setSelected(current.id.slice(0, i) + (on ? '0' : '1') + current.id.slice(i + 1))}>
                  {port} {phaseDeg}° · {on ? '开' : '关'}
                </button>;
              })}
              <span title="以单路入射功率为 1">OUT {power.toFixed(6)}</span>
              <div className="relative h-1.5 min-w-12 flex-1 rounded bg-hover" title="单路参考功率 = 1，竖线为判决门限">
                <div className="h-full rounded bg-chart-1" style={{width: `${Math.min(power, 1) * 100}%`}} />
                <i className="absolute -top-1 h-3.5 w-px bg-heading" style={{left: `${threshold * 100}%`}} />
              </div>
              <span aria-live="polite">{power > threshold ? '高于' : power < threshold ? '低于' : '等于'}门限 {threshold} · <b className="text-accent-foreground">逻辑 {Number(term.decision)}</b></span>
            </div>
            <div className="flex items-center gap-2 text-muted-foreground">
              <span>第 {frame.iteration}/{last} 轮 · {historical ? '无光场' : current.id === '11' ? '反相相消' : current.id === '00' ? '无入射光' : '单路入射'}</span>
              <input className="min-w-0 flex-1" type="range" aria-label="优化轮次" min={0} max={last} value={index} onChange={e => seek(e.target.valueAsNumber)} />
              <button className="text-chart-1 disabled:opacity-50" disabled={!historical} onClick={() => seek(last)}>回末轮</button>
              <button className="text-chart-1" onClick={() => { seek(last); setSelected('10'); }}>重置</button>
            </div>
          </div>}
          {(warning || error || networkError) && <div className="studio-alert text-xs" role="alert">{warning || error || networkError}{networkError && <Button variant="ghost" size="sm" onClick={() => setConnection(n=>n+1)}>重连</Button>}</div>}
          <div className="min-h-0 flex-1"><DeviceCanvas config={config} structure={frame?.structure ?? active?.structure ?? result?.structure} field={visible?.field} operatingCase={conditions ?? current} onSection={conditions ? undefined : open} /></div>
      </>}
      results={<><DeviceResults config={config} curve={historical ? replay.curve.slice(0, index + 1) : active?.curve ?? result?.curve ?? []} logs={active?.logs ?? result?.logs ?? []} testing={!!conditions} test={test?.result} selected={current.id} onSelect={setSelected} onEdit={busy ? undefined : open} />{replay && <div><Button size="sm" onClick={showGuide}>提取为模型</Button></div>}{!replay && result && !conditions && !busy && !edited && <Extraction ref={extract} key={result.taskId} result={result} project={project} wavelengths={chip&&testWavelengths(chip.config)} target={target}
        openChip={(id,revision,selection) => workspace.navigate(workspaceUrl({kind:'chip',id,revision,selection}))}/>}</>}
      assistant={replayAssistant ? replayAssistant({
        id: current.id, index, close: () => panels.setAssistant(false),
        select: (id, next) => { seek(next); setSelected(id); },
      }) : <AssistantPanel project={assistantProject} execute={execute} onClose={() => panels.setAssistant(false)} />}
      status={<>{replay ? <span className="text-accent-foreground">真实预计算 · 只读</span> : <><span className={online ? "text-success" : "text-warning"}>{online ? "计算服务已连接" : "等待连接"}</span><i className="studio-divider" />{edited?'未保存':project.projectId==='new'?'新工程':`D${project.designVersion} · r${project.revision}`} · {state}</>}<span className="flex-1" />
      <span className="studio-footer-project">{result?.metadata.model ?? "二维 FDFD · 有效折射率近似"}</span><span>{config.material} · {config.thicknessNm} nm</span><span>{conditions?.wavelength ?? current.wavelength} nm</span></>}
    />
  </>;
}
