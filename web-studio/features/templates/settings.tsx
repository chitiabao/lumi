'use client';

import { constraints, type ChipConfig, type DeviceConfig } from '@/lib/contracts/generated';
import { useState } from 'react';
import { ModelPicker } from '@/features/schematic/ModelPicker';
import { modelPaths } from '@/features/chip/models';
import { Routing } from '../chip/routing';
import { Excitation } from '../chip/excitation';
import { DeviceEditor } from '../device/editor';
import { parseGrid } from '../device/mesh';
import styles from './settings.module.css';

type Config = ChipConfig | DeviceConfig;
type Props = { config: Config; onChange: (v: Config) => void };

function ChipSettings({ config, onChange }: Props & { config: ChipConfig }) {
  const [path,setPath]=useState('');
  const instances = modelPaths(config).filter(i => i.model.kind !== 'phase');
  const root = config.design.circuits.find(c => c.id === config.design.root);
  const inputs = root?.ports.filter(p => p.direction === 'in') ?? [];
  const outputs = root?.ports.filter(p => p.direction === 'out') ?? [];
  const { target } = config.control;
  const errors: string[] = [];
  if (config.test.mode !== 'single') {
    if (!inputs.length || inputs.length !== outputs.length) errors.push('选路需要数量相同的输入和输出端口');
    if (target.length !== inputs.length) errors.push(`需要为 ${inputs.length} 个输入分别指定目标`);
    target.forEach((t, i) => {
      if (!Number.isInteger(t) || t < 1 || t > outputs.length) errors.push(`IN${i + 1} 的目标 OUT${t} 越界`);
      else if (target.indexOf(t) !== i) errors.push(`OUT${t} 重复分配`);
    });
    const missing = outputs.flatMap((_, i) => target.includes(i + 1) ? [] : [`OUT${i + 1}`]);
    if (missing.length) errors.push(`缺少 ${missing.join('、')}`);
  }
  return <div className={styles.chip}>
    <label>芯片名称<input value={config.name} onChange={e => onChange({ ...config, name: e.target.value })} /></label>
    {errors.length > 0 && <div role="alert" className="text-destructive">
      目标排列有误，{errors.join('，')}。每个输出只能分配一次。
      {!!inputs.length && inputs.length === outputs.length && <button type="button" onClick={() => onChange({
        ...config, control: { ...config.control, target: inputs.map((_, i) => i + 1) },
      })}>恢复顺序排列</button>}
    </div>}
    {instances.length>0 && <details><summary>模型库 · 默认使用模板快照</summary>
      <select aria-label="替换实例" value={path} onChange={e=>setPath(e.target.value)}><option value="">选择实例</option>{instances.map(item=><option key={item.path}>{item.path}</option>)}</select>
      {instances.some(item => item.path === path) && <ModelPicker key={path} path={path} config={config} onChange={onChange}/>}
    </details>}
    {config.design.switches.length ? <Routing config={config} onChange={onChange} /> : <>
      {!root?.instances.length && <p>从空白顶层开始。进入工作台后添加器件、连接端口，再设置输入光。</p>}
      <Excitation config={config} onChange={onChange} />
    </>}
  </div>;
}

const sections = [
  ['setup', '基础与求解设置'], ['ports', '端口'], ['guides', '波导与变量'], ['cases', '工况'], ['goals', '优化目标'],
] as const;

export function Settings({ config, onChange }: Props) {
  const { min, max } = constraints.DeviceConfig.gridNm;
  return <div className={styles.panel}>
    {'design' in config ? <ChipSettings config={config} onChange={onChange} /> : sections.map(([section, title]) =>
      <details key={section} open={section === 'setup'}>
        <summary>{title}</summary>
        <DeviceEditor section={section} config={config} onChange={onChange} mesh={
          <label className="grid gap-1">网格间距 (nm)
            <input type="number" min={min} max={max} step={1} value={config.gridNm || ''}
              aria-invalid={parseGrid(String(config.gridNm)) === null}
              onChange={e => onChange({ ...config, gridNm: Number(e.target.value) })} />
            {parseGrid(String(config.gridNm)) === null && <span className="text-destructive">请输入 {min}–{max} nm 的整数间距。</span>}
          </label>
        } />
      </details>)}
  </div>;
}
