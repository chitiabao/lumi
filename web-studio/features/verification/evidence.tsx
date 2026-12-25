"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { request } from "@/lib/api/live";
import type { ChipConfig } from "@/lib/contracts/generated";
import styles from "./evidence.module.css";

const kinds = {
  process: ["工艺角 · 线宽", "nm"], dispersion: ["材料色散 · 折射率", "1"],
  thermal: ["热串扰 · 邻道温升", "K"], power: ["控制功耗", "mW"], "3d": ["三维对照 · 功率透射比", "1"],
};
const states = { missing: "缺失", partial: "部分覆盖", stale: "过期", covered: "采样点已覆盖" };
const points = z.array(z.number());
const reportSchema = z.object({
  geometryVersion: z.string(), operatingVersion: z.string(), requestedNm: points, manufacturingSignoff: z.literal(false),
  coverage: z.array(z.object({
    kind: z.enum(["process", "dispersion", "thermal", "power", "3d"]), ids: z.array(z.string()),
    status: z.enum(["missing", "partial", "stale", "covered"]), reasons: z.array(z.string()),
    coveredNm: points, staleNm: points, missingNm: points, outsideNm: points,
  })),
});
type Report = z.infer<typeof reportSchema>;
type Props = { config: ChipConfig; onChange: (c: ChipConfig) => void };
const endpoint = "/api/chips/evidence";
const pretty = (data: unknown) => JSON.stringify(data, null, 2);
const message = (error: unknown) => error instanceof Error ? error.message : "请求失败";

function Coverage({ report, records }: { report: Report; records: ChipConfig["evidence"] }) {
  const byId = new Map(records.map(record => [record.id, record]));
  return <div className={styles.grid}>
    {report.coverage.map(row => {
      const first = byId.get(row.ids[0]);
      const conditions = first?.conditions as Record<string, string> | undefined;
      return <details key={`${row.kind}:${row.ids.join()}`} className={styles.card}>
        <summary>
          <span>{kinds[row.kind][0]}</span>
          <strong data-state={row.status}>{states[row.status]} · {row.coveredNm.length}/{report.requestedNm.length}</strong>
          {conditions && <small>{conditions.corner} · {conditions.temperatureK} K · {conditions.structure} · {conditions.modelId} @ {conditions.modelVersion}</small>}
          {row.reasons.length > 0 && <small>{row.reasons.join("，")}</small>}
        </summary>
        {[["覆盖", row.coveredNm], ["缺失", row.missingNm], ["过期", row.staleNm], ["本次范围外", row.outsideNm]].map(([label, values]) =>
          Array.isArray(values) && values.length > 0 && <p key={String(label)}>{label} · {values.join("、")} nm</p>)}
        {row.ids.map(id => <details key={id}>
          <summary>{id} · {String(byId.get(id)?.source)}{byId.get(id)?.planned ? " · 待测计划" : ""}</summary>
          <pre>{pretty(byId.get(id))}</pre>
        </details>)}
      </details>;
    })}
  </div>;
}

const experiments = {
  process: { widthNm: null, thicknessNm: null, widthBiasNm: null, thicknessBiasNm: null, neff: null, dnDwPerNm: null, dnDhPerNm: null },
  dispersion: { referenceNm: null, n: null, dnPerNm: null, d2nPerNm2: null, wavelengthsNm: [] },
  thermal: { voltageV: [], resistanceOhm: [], thermalKPerMw: [[]] },
  power: { voltageV: [], resistanceOhm: [] },
};
const hints = {
  process: "按宽度、厚度偏差和一阶灵敏度（1/nm）估算有效折射率，仅适用于参考尺寸附近。",
  dispersion: "填参考折射率、一阶与二阶导数（1/nm、1/nm²）和采样点。局部二阶展开计算 n 与群折射率 n − λ dn/dλ。",
  thermal: "逐通道填电压和电阻。稳态热阻矩阵（K/mW）的行对应受热端，列对应热源。总温升为 Rₜₕ P，串扰仅计非对角贡献。",
  power: "逐通道填电压（V）和电阻（Ω）。按 V²/R 求直流加热功耗（mW），不含驱动器损耗。",
};

function Experiment({ kind }: { kind: keyof typeof experiments }) {
  const [input, setInput] = useState(pretty({ kind, ...experiments[kind] }));
  const [output, setOutput] = useState("");
  const [pending, setPending] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function run() {
    const abort = new AbortController();
    controller.current = abort;
    setPending(true);
    try {
      const data = JSON.parse(input);
      if (data?.kind !== kind) throw new Error("请通过上方选项切换计算类型");
      const result = await request(`${endpoint}/experiment`, z.object({ source: z.literal("teaching"), manufacturingSignoff: z.literal(false) }).passthrough(), abort.signal, data);
      setOutput(pretty(result));
    } catch (error) {
      if (!abort.signal.aborted) setOutput(message(error));
    } finally { setPending(false); }
  }
  return <>
    <p>{hints[kind]}</p>
    <textarea aria-label="教学计算参数 JSON" rows={9} value={input} disabled={pending} onChange={e => { setInput(e.target.value); setOutput(""); }} />
    <button type="button" disabled={pending} onClick={run}>{pending ? "计算中…" : "计算工况"}</button>
    {output && <pre aria-live="polite">{output}</pre>}
  </>;
}

function Panel({ config, onChange }: Props) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [preview, setPreview] = useState<{ report: Report; records: ChipConfig["evidence"] }>();
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<keyof typeof kinds>("process");
  const [lab, setLab] = useState<keyof typeof experiments>("thermal");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    request(endpoint, reportSchema, abort.signal, config).then(setReport).catch(err => {
      if (!abort.signal.aborted) setError(message(err));
    });
    return () => abort.abort();
  }, [config]);

  function template() {
    setPreview(undefined);
    setDraft(pretty({ id: "", kind, geometryVersion: report?.geometryVersion, unit: kinds[kind][1],
      conditions: { corner: "", temperatureK: null, structure: "", modelId: "", modelVersion: "", mode: "", operatingVersion: report?.operatingVersion },
      source: "", sourceVersion: "", calibration: "", parameters: { widthNm: null }, parameterUnits: { widthNm: "nm" },
      planned: false, samples: [{ wavelengthNm: null, value: null, error: null }],
    }));
  }

  async function validate() {
    const signal = controller.current?.signal;
    if (!signal) return;
    setBusy(true);
    setError("");
    try {
      const raw = JSON.parse(draft);
      const imported = z.array(z.record(z.string(), z.unknown())).min(1).parse(Array.isArray(raw) ? raw : [raw]);
      const records = [...config.evidence, ...imported];
      const checked = await request(endpoint, reportSchema, signal, { ...config, evidence: records });
      setPreview({ report: checked, records });
    } catch (err) {
      if (!signal.aborted) setError(message(err));
    } finally { setBusy(false); }
  }

  return <section className={styles.panel} aria-label="工程验证证据">
    <h3>工程验证 · 外部证据</h3>
    <p>按中心波长与扫描点逐项核对，同一来源与工况内统计。覆盖仅表示有记录，来源真实性与误差仍须复核，不能用于制造签核。</p>
    {!report && !error && <p role="status">正在核对版本与采样点…</p>}
    {report && <>
      <details><summary>几何版本 · {report.geometryVersion.slice(0, 12)} · {report.requestedNm.length} 个波长</summary>
        <p>geometryVersion · {report.geometryVersion}</p><p>operatingVersion · {report.operatingVersion}</p>
        <p>{report.requestedNm.join("、")} nm</p>
      </details>
      <Coverage report={report} records={config.evidence} />
    </>}
    <details>
      <summary>导入外部记录或登记待测计划</summary>
      <p>粘贴单条或数组 JSON。模板使用当前版本，请保留外部原始版本。填写来源、版本、校准依据、结构、模式和参数单位。error 为同单位绝对误差，1 表示无量纲。待测计划填 planned 为 true 并清空 samples 数组。</p>
      <p>模型 · {config.design.models.map(model => `${model.id} @ ${model.version}`).join("、") || "尚未定义"}</p>
      <div className={styles.actions}>
        <select aria-label="证据类型" value={kind} onChange={e => setKind(e.target.value as keyof typeof kinds)}>
          {Object.entries(kinds).map(([key, [name, unit]]) => <option key={key} value={key}>{name} ({unit})</option>)}
        </select>
        <button type="button" disabled={busy || !report} onClick={template}>填入空模板</button>
      </div>
      <textarea rows={12} aria-label="外部证据 JSON" disabled={busy} value={draft} onChange={e => { setPreview(undefined); setDraft(e.target.value); }} />
      <button type="button" disabled={busy || !draft || !report} onClick={validate}>{busy ? "校验中…" : "校验并预览"}</button>
      {preview && <>
        <p>导入后覆盖预览</p><Coverage report={preview.report} records={preview.records} />
        <button type="button" onClick={() => onChange({ ...config, evidence: preview.records })}>确认追加 {preview.records.length - config.evidence.length} 条记录</button>
      </>}
    </details>
    {error && <p role="alert">{error}</p>}
    <details>
      <summary>工况计算 · 教学模型</summary>
      <p>用自己的参数替换空值。计算结果独立展示，不计入外部证据。三维结果仅支持导入。</p>
      <select aria-label="计算类型" value={lab} onChange={e => setLab(e.target.value as keyof typeof experiments)}>
        {Object.keys(experiments).map(key => <option key={key} value={key}>{kinds[key as keyof typeof experiments][0]}</option>)}
      </select>
      <Experiment key={lab} kind={lab} />
    </details>
  </section>;
}

export function Evidence({ config, onChange }: Props) {
  const { design, control, test, evidence } = config;
  return <Panel key={JSON.stringify([design, control, test, evidence])} config={config} onChange={onChange} />;
}
