"use client";

import { createContext, useContext, useEffect, useState } from 'react';

export const ModelActions = createContext<((path:string,entry:ChipLibraryEntry,scope:'current'|'all'|'place')=>void) | null>(null);
import type { ChipConfig, ChipModel } from '@/lib/contracts/generated';
import type { ChipLibraryEntry } from '@/lib/api/models';
import { models } from '@/lib/api/models';
import { compatibilityIssue, modelPaths, phaseWarning, replaceModel } from '@/features/chip/models';
import { locate } from './net';

export function ModelPicker({ config, path, onChange, onDesign, library }: { config: ChipConfig; path: string; onChange: (c: ChipConfig) => void; onDesign?: (path: string) => void; library?: ChipLibraryEntry[] }) {
  const [loaded, setEntries] = useState<ChipLibraryEntry[]>([]);
  const entries = library ?? loaded;
  const preview = useContext(ModelActions);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const paths = modelPaths(config);
  const current = paths.find(item => item.path === path);
  const affected = paths.filter(item => item.model.id === current?.model.id).map(item=>item.path);
  const loadLibrary = !library && !!current && current.model.kind !== 'phase';
  useEffect(() => {
    if (loadLibrary) models.list().then(setEntries, e => setError(e instanceof Error ? e.message : String(e)));
  }, [loadLibrary]);
  if (!current) return <p>请选择叶实例</p>;
  if (current.model.kind === 'phase') return <p>{phaseWarning}</p>;
  const conflicts = affected.flatMap(item => Object.keys(locate(config.design, item).selected?.params ?? {}).map(name => `${item}.params.${name}`));
  const apply = (model: ChipModel | undefined, all: boolean) => {
    try { onChange(replaceModel(config, path, model, all)); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return <section aria-label="模型选择">
    <h3>模型 · {path}</h3>
    {current && <p>当前 {current.model.id} v{current.model.version}　影响路径 {path}</p>}
    <select aria-label="模型" value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="">选择库模型</option>
      {entries.map(entry => {
        const issue = compatibilityIssue(config, entry.model, current.model);
        return <option key={`${entry.id}@${entry.version}`} disabled={!!issue} value={`${entry.id}@${entry.version}`}>{entry.name} · {entry.id} v{entry.version} · {issue ?? '兼容'}</option>;
      })}
    </select>
    {selected && (() => {
      const entry = entries.find(item => `${item.id}@${item.version}` === selected);
      if (!entry) return null;
      const issue = compatibilityIssue(config, entry.model, current.model);
      if (issue) return <p role="alert">{issue}</p>;
      return <div><p>{entry.name}　端口映射 {Object.entries(entry.portMap).map(([a, b]) => `${a}→${b}`).join(' · ') || '无'}</p><small>结构 {entry.structureVersion} · {entry.structureDigest}　引用 {entry.references.join(' · ') || '无'}</small>
        <p>替换保留接线，原结果将过期。全部替换会影响 {affected.join('、')}</p>
        {!!conflicts.length && <p>请在原理图中移除目标实例的冲突参数。全部替换涉及 {conflicts.join('、')}</p>}
        <div><button onClick={() => preview ? preview(path,entry,'current') : apply(entry.model, false)}>应用当前</button><button onClick={() => preview ? preview(path,entry,'all') : apply(entry.model, true)}>应用全部同模型</button></div></div>;
    })()}
    <div><button onClick={() => apply(undefined, false)}>恢复默认</button>{onDesign&&(current?.model.kind==='extracted'&&!current.model.calibration.source?<small>仅模型快照，无法打开来源</small>:current?.model.kind!=='waveguide'&&<button onClick={() => onDesign(path)}>{current?.model.calibration.source?'打开关联器件':'在器件工作台设计'}</button>)}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}
