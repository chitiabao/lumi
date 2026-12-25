import { ModelPicker } from './ModelPicker';
import { phaseWarning } from '@/features/chip/models';
import { useState } from 'react';
import { ArrowUpRight, ChevronRight, Plus, Trash2, Unlink } from 'lucide-react';
import type { ChipConfig, ChipInstance, ChipModel, Circuit } from '@/lib/contracts/generated';
import { addPorts, canInsert, canSeedInput, definition, endpoints, join, nextId, occupied, owner, regroup, removePort, replaceCircuit } from './net';
import s from './schematic.module.css';

type Props = {
  config: ChipConfig; circuit: Circuit; prefix: string; selected?: ChipInstance;
  onDesign?: (instance:string)=>void;
  onGuide?: () => void;
  onSelect: (path: string) => void; onChange: (config: ChipConfig) => void;
};

const kinds = { coupler: '耦合器', phase: '移相器', waveguide: '波导', extracted: '提取模型' };
function typeName(item: ChipModel | Circuit) {
  return 'kind' in item ? kinds[item.kind] : '子电路';
}

function Tree({ config, circuit, prefix, selection, onSelect, ancestors = [] }: Pick<Props, 'config' | 'circuit' | 'prefix' | 'onSelect'> & { selection: string; ancestors?: string[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return circuit.instances.map(i => {
    const key = join(prefix, i.id);
    const item = definition(config.design, config.design.overrides[key] ?? i.ref);
    const child = item && 'instances' in item && !ancestors.includes(item.id) && item.id !== circuit.id ? item : undefined;
    const open = expanded[key] ?? selection.startsWith(key + '/');
    const active = key === selection;
    const name = i.name.trim() || (item ? typeName(item) : i.ref);
    return <div key={key} className={s.branch}>
      <div className={s.row} data-active={active}>
        {child && <button className={s.toggle} aria-label={`${open ? '折叠' : '展开'} ${key}`} aria-expanded={open} onClick={() => setExpanded({ ...expanded, [key]: !open })}><ChevronRight size={14} style={{ transform: open ? 'rotate(90deg)' : undefined }} /></button>}
        <button className={s.instance} aria-pressed={active} title={`${name} · ${key} · ${i.ref}`} onClick={() => onSelect(key)}><span>{name}</span><small>{i.id}</small></button>
        {child && <button className={s.enter} title={`进入子电路 ${key}`} onClick={() => {
          setExpanded({ ...expanded, [key]: true });
          onSelect(`${key}/`);
        }}><ArrowUpRight size={14} /></button>}
      </div>
      {child && open && <Tree {...{ config, selection, onSelect }} circuit={child} prefix={key} ancestors={[...ancestors, circuit.id]} />}
    </div>;
  });
}

const labels: Record<string, string> = { ratio: '交叉比 [0, 1]', phaseRad: '相位 rad', lengthUm: '长度 μm ≥ 0', neff: '有效折射率 > 0', lossDb: '损耗 dB ≥ 0' };
function NumberField({ name, value, save }: { name: string; value: number; save: (n: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  const n = Number(draft);
  const valid = draft.trim() !== '' && Number.isFinite(n) && (name === 'phaseRad' || (name === 'neff' ? n > 0 : n >= 0)) && (name !== 'ratio' || n <= 1);
  return <label className={s.row}>{labels[name] ?? name}
    <input type="number" step="any" value={draft} aria-invalid={!valid} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') setDraft(String(value));
    }} onBlur={() => { if (valid && n !== value) save(n); }} />
    {!valid && <small role="alert">数值无效，未应用</small>}
  </label>;
}

export function Inspector({ config, circuit: c, prefix, selected, onChange, onSelect, onDesign, onGuide }: Props) {
  const d = config.design;
  const [checked, setChecked] = useState<string[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [ref, setRef] = useState('');
  const library = [...d.models, ...d.circuits].filter(item => canInsert(d, c.id, item.id));
  const choice = library.find(item => item.id === ref) ?? library[0];
  const selection = selected ? join(prefix, selected.id) : prefix ? `${prefix}/` : '';
  const model = selected && d.models.find(m => m.id === (d.overrides[selection] ?? selected.ref));
  const update = (patch: Partial<Circuit>) => onChange(replaceCircuit(config, { ...c, ...patch }));
  const edit = (patch: Partial<ChipInstance>) => update({ instances: c.instances.map(i => i === selected ? { ...i, ...patch } : i) });
  const used = occupied(c);
  const all = endpoints(d, c);
  const free = all.filter(p => !used.has(p.key));
  const outputs = free.filter(p => p.direction === 'out');
  const source = outputs.find(p => p.key === from) ?? outputs[0];
  const inputs = free.filter(p => p.direction === 'in' && p.mode === source?.mode && owner(p.key) !== owner(source.key));
  const target = inputs.find(p => p.key === to) ?? inputs[0];
  const groupIds = c.instances.filter(i => checked.includes(i.id)).map(i => i.id);
  const group = nextId([...d.circuits, ...d.models, ...c.instances], 'block');
  const root = d.circuits.find(item => item.id === d.root)!;
  return <aside className={s.inspector} onClickCapture={onGuide ? e => {
    const target = e.target as Element;
    if (target.closest(`.${s.tree},summary`) || !target.closest('button,input,select')) return;
    e.preventDefault();
    e.stopPropagation();
    onGuide();
  } : undefined} onKeyDownCapture={onGuide ? e => {
    if (e.key !== 'Tab' && (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
      e.preventDefault();
      onGuide();
    }
  } : undefined}>
    <details open><summary>工程树 · {d.root}</summary>
      <div className={s.tree}><Tree config={config} circuit={root} prefix="" selection={selection} onSelect={onSelect} /></div>
      {!c.instances.length && <p>当前电路为空。先添加实例，再连接端口或将悬空端口引出。</p>}
      <div className={s.add}><select aria-label="实例类型" value={choice?.id ?? ''} onChange={e => setRef(e.target.value)}>{library.map(item => <option key={item.id} value={item.id}>{typeName(item)} · {item.id}</option>)}</select>
        <button className={s.primary} disabled={!choice} onClick={() => {
          const id = nextId(c.instances, 'u');
          update({ instances: [...c.instances, { id, ref: choice.id, name: '', params: {} }] });
          onSelect(join(prefix, id));
        }}><Plus size={14} />添加实例</button></div>
    </details>
    {prefix && <p>正在编辑 {c.id} 定义，修改影响全部引用。</p>}
    {selected && <details open key={selection} data-instance={selection} tabIndex={-1}><summary>实例 · {selection}</summary>
      <label className={s.row}>显示名<input value={selected.name} placeholder={selected.id} onChange={e => edit({ name: e.target.value })} /></label>
      {model && <>
        <p>{model.id} v{model.version} · {model.minNm}–{model.maxNm} nm · {model.reference}</p>
        {model.kind === 'phase' ? <p>{phaseWarning}</p> : <details><summary>替换模型与器件设计</summary><ModelPicker config={config} path={selection} onChange={onChange} onDesign={onDesign}/></details>}
        {Object.keys(selected.params).map(name => <button key={name} onClick={() => {
          const params = { ...selected.params };
          delete params[name];
          edit({ params });
        }}>移除实例参数 {name}</button>)}
        {Object.entries({ ...(model.kind === 'extracted' ? {} : { lossDb: 0 }), ...model.params, ...selected.params }).map(([name, value]) =>
          <NumberField key={`${name}-${value}`} name={name} value={value} save={n => edit({ params: { ...selected.params, [name]: n } })} />)}
        {model.kind === 'phase' && <><p>单实例控制 · 覆盖默认相位</p><NumberField name="phaseRad" key={`phase-${config.control.phases[selection] ?? selected.params.phaseRad ?? model.params.phaseRad}`} value={config.control.phases[selection] ?? selected.params.phaseRad ?? model.params.phaseRad} save={n => onChange({ ...config, control: { ...config.control, phases: { ...config.control.phases, [selection]: n } } })} /></>}
      </>}
      <div className={s.row}><button className={s.danger} onClick={() => { onChange(regroup(config, c, [selected.id])); const next = c.instances.find(i => i !== selected); onSelect(next ? join(prefix, next.id) : prefix ? `${prefix}/` : ''); }}><Trash2 size={14} />删除实例及连线</button></div>
    </details>}
    <details open><summary>连接 · {c.links.length} 条 / {free.length} 个悬空端口</summary>
      {free.length > 0 && <><p>{free.map(p => p.key).join(' · ')}</p>
        <div className={s.row}>{[outputs, inputs].map((list, idx) => <select key={idx} aria-label={idx ? '目标输入端口' : '起点输出端口'} value={(idx ? target : source)?.key ?? ''} onChange={e => (idx ? setTo : setFrom)(e.target.value)}>{list.map(p => <option key={p.key}>{p.key}</option>)}</select>)}
          <button disabled={!source || !target} onClick={() => update({ links: [...c.links, { id: nextId(c.links, 'l'), source: source.key, target: target.key, neff: 2.4, lossDb: 0, lengthUm: 0 }] })}>连线</button></div></>}
      {c.links.map(l => <div key={l.id} className={s.row}><span>{l.source} → {l.target}</span><button title={`断开 ${l.source} → ${l.target}`} onClick={() => update({ links: c.links.filter(link => link !== l) })}><Unlink size={14} /></button></div>)}
    </details>
    <details open><summary>外部端口映射</summary>
      {c.ports.map(port => <div key={port.id} className={s.row}>{port.id}
        <select aria-label={`映射 ${port.id}`} value={c.bindings[port.id] ?? ''} onChange={e => {
          const bindings = { ...c.bindings };
          if (e.target.value) bindings[port.id] = e.target.value;
          else delete bindings[port.id];
          update({ bindings });
        }}><option value="">未映射</option>{all.filter(p => p.direction === port.direction && p.mode === port.mode && (!used.has(p.key) || c.bindings[port.id] === p.key)).map(p => <option key={p.key}>{p.key}</option>)}</select>
        <button title={`删除 ${port.id} 及上层连接`} onClick={() => onChange(removePort(config, c, port.id))}><Trash2 size={14} /></button></div>)}
      <button className={s.expose} disabled={!free.length} onClick={() => onChange(addPorts(config, c))}>引出全部悬空端口（{free.length}）</button>
      <div className={s.row}>{(['in', 'out'] as const).map(direction => <button key={direction} onClick={() => onChange(addPorts(config, c, direction))}><Plus size={13} />{direction === 'in' ? '输入' : '输出'}</button>)}</div>
      {canSeedInput(config, c) ? <p>单次相干仿真中，首个顶层输入默认使用单位激励（1 + 0i），可在「仿真」中修改。</p> :
        c.id === d.root && config.test.mode === 'single' && c.ports.filter(p => p.direction === 'in').map(p => {
          const input = config.test.inputs[p.id];
          return input?.re === 1 && input.im === 0 && <p key={p.id}>{p.id} 使用单位激励（1 + 0i），可在「仿真」中修改。</p>;
        })}
    </details>
    <details><summary>封装子电路</summary>
      {c.instances.map(i => <label className={s.row} key={i.id}><input type="checkbox" checked={checked.includes(i.id)} onChange={e => setChecked(e.target.checked ? [...checked, i.id] : checked.filter(id => id !== i.id))} />{i.id} · {i.ref}</label>)}
      <div className={s.row}><button disabled={!groupIds.length} onClick={() => { onChange(regroup(config, c, groupIds, group)); setChecked([]); onSelect(join(prefix, group)); }}>封装为 {group}</button></div>
    </details>
  </aside>;
}
