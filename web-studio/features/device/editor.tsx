import { useState, type ReactNode } from 'react';
import type { Channel, ControlPoint, DeviceConfig, Guide, Objective, OperatingCase, Port, Variable } from '@/lib/contracts/generated';

const pair = 'grid grid-cols-2 gap-2';
const stack = 'min-w-0 space-y-2 text-xs';
const row = 'flex items-center justify-between gap-2';
const muted = 'text-[11px] text-muted-foreground';
const check = 'flex items-center gap-1.5 accent-primary-edge';

function replace<T>(items: T[], i: number, next: T) {
  return items.map((item, index) => index === i ? next : item);
}

function remove<T>(items: T[], i: number) {
  return items.filter((_, index) => index !== i);
}

function nextId(items: { id: string }[], prefix: string) {
  let n = 1;
  while (items.some(item => item.id === `${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

function Panel({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <section className="min-w-0 space-y-2 rounded-lg border bg-card p-2.5 text-xs">
    <div className={row}><h3 className="font-semibold text-heading">{title}</h3>{action}</div>
    {children}
  </section>;
}

function Add({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <button type="button" disabled={disabled} onClick={onClick} className="w-full rounded-md border border-dashed border-input py-1 text-xs text-accent-foreground hover:enabled:bg-accent disabled:opacity-40">＋ {children}</button>;
}

function Delete({ label, reason, onClick }: { label: string; reason?: string; onClick: () => void }) {
  return <button type="button" aria-label={`删除${label}`} title={reason || `删除${label}`} disabled={!!reason} onClick={onClick}
    className="shrink-0 rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:enabled:bg-destructive/10 hover:enabled:text-destructive disabled:opacity-50">删除</button>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1"><span className={muted}>{label}</span>{children}</label>;
}

function Num({ label, value, set, disabled }: { label: string; value: number; set: (n: number) => void; disabled?: boolean }) {
  const [draft, edit] = useState<string>();
  return <Field label={label}><input inputMode="decimal" className="min-w-0 tabular-nums disabled:opacity-50" disabled={disabled}
    value={draft ?? Number(value.toPrecision(8))} onFocus={() => edit(String(value))} onBlur={() => edit(undefined)} onChange={event => {
      const raw = event.target.value;
      edit(raw);
      if (raw.trim() && Number.isFinite(Number(raw))) set(Number(raw));
    }} /></Field>;
}

function Id({ value, set, items }: { value: string; set: (id: string) => void; items: { id: string }[] }) {
  const [draft, edit] = useState<string>();
  const duplicate = draft !== undefined && draft !== value && items.some(item => item.id === draft);
  return <Field label="标识"><input maxLength={64} value={draft ?? value} onChange={e => edit(e.target.value)}
    onKeyDown={e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); }
      if (e.key === 'Escape') edit(undefined);
    }} onBlur={() => {
      if (draft && !duplicate && draft !== value) set(draft);
      edit(undefined);
    }} />{duplicate && <span className="text-destructive">标识已存在</span>}</Field>;
}

function channels(ports: Port[], side: Port['side']): Channel[] {
  return ports.filter(p => p.side === side).flatMap(p => p.modes.map(mode => ({ port: p.id, mode })));
}

function available(all: Channel[], used: Channel[]) {
  return all.filter(c => !used.some(u => u.port === c.port && u.mode === c.mode));
}

function ChannelSelect({ label, all, used, index, set }: {
  label: string; all: Channel[]; used: Channel[]; index: number; set: (c: Channel) => void;
}) {
  const options = available(all, remove(used, index));
  const current = options.findIndex(c => c.port === used[index].port && c.mode === used[index].mode);
  return <select aria-label={label} className="min-w-0" value={current} onChange={e => set(options[Number(e.target.value)])}>
    {current < 0 && <option disabled value={-1}>请选择通道</option>}
    {options.map(({ port, mode }, i) => <option key={i} value={i}>{port} · {mode}</option>)}
  </select>;
}

type CaseProps = { value: OperatingCase; ports: Port[]; onChange: (value: OperatingCase) => void };

export function CaseEditor(props: CaseProps) {
  return <CaseFields {...props} items={[props.value]} />;
}

function CaseFields({ value, ports, onChange, items }: CaseProps & { items: OperatingCase[] }) {
  const { inputs } = value;
  const all = channels(ports, 'left');
  const next = available(all, inputs)[0];
  const update = (patch: Partial<OperatingCase>) => onChange({ ...value, ...patch });
  return <div className={stack}>
    <div className={pair}>
      <Id value={value.id} items={items} set={id => update({ id })} />
      <Num label="波长 (nm)" value={value.wavelength} set={wavelength => update({ wavelength })} />
    </div>
    <Field label="归一化"><select value={value.normalization ?? 'incident'} onChange={e => update({ normalization: e.target.value as OperatingCase['normalization'] })}>
      <option value="incident">总入射功率</option><option value="single">单路参考功率</option>
    </select></Field>
    {inputs.map((input, i) => {
      const change = (patch: Partial<typeof input>) => update({ inputs: replace(inputs, i, { ...input, ...patch }) });
      return <div key={i} className="space-y-1.5 border-t pt-2">
        <div className={row}><span className="shrink-0">输入 {i + 1}</span>
          <ChannelSelect label={`输入通道 ${i + 1}`} all={all} used={inputs} index={i} set={change} />
          <Delete label={`输入 ${i + 1}`} reason={inputs.length === 1 ? '至少保留一个输入' : ''} onClick={() => update({ inputs: remove(inputs, i) })} />
        </div>
        <div className={pair}>
          <Num label="振幅" value={input.amplitude} set={amplitude => change({ amplitude })} />
          <Num label="相位 (°)" value={input.phaseDeg} set={phaseDeg => change({ phaseDeg })} />
        </div>
      </div>;
    })}
    <Add disabled={!next} onClick={() => update({ inputs: [...inputs, { ...next, amplitude: 1, phaseDeg: 0 }] })}>添加输入</Add>
  </div>;
}

type EditorProps = {
  mesh: ReactNode;
  config: DeviceConfig;
  onChange: (config: DeviceConfig) => void;
  section: 'setup' | 'ports' | 'guides' | 'cases' | 'goals';
};

function variableFor(guide: Guide, point: number, parameter: Variable['parameter']): Variable {
  const value = guide.points[point][parameter];
  return { guide: guide.id, point, parameter, lower: value * 0.8, upper: value * 1.2, unit: 'nm' };
}

export function DeviceEditor({ config, onChange, section, mesh }: EditorProps) {
  const { ports, cases, guides = [], objectives = [], variables = [], mode } = config;
  const update = (patch: Partial<DeviceConfig>) => onChange({ ...config, ...patch });
  const geometry = mode === 'geometry' || mode === 'joint';
  const left = ports.filter(p => p.side === 'left');
  const right = ports.filter(p => p.side === 'right');
  const outputs = channels(ports, 'right');

  if (section === 'setup') {
    function changeMode(next: DeviceConfig['mode']) {
      const guide = guides.find(g => g.points.length);
      const active = next === 'geometry' || next === 'joint';
      update({ mode: next, iterations: next === 'forward' ? 0 : (config.iterations || 10),
        variables: !active ? [] : variables.length || !guide ? variables : [variableFor(guide, 0, 'widthNm')] });
    }
    return <div className={stack}>
      <Panel title="器件与材料">
        <Field label="器件名称"><input maxLength={128} value={config.name} onChange={e => update({ name: e.target.value })} /></Field>
        <div className={pair}>
          <Field label="材料"><select value={config.material ?? 'SOI'} onChange={e => update({ material: e.target.value as DeviceConfig['material'] })}>
            <option>SOI</option><option>SiN</option>
          </select></Field>
          <Num label="厚度 (nm)" value={config.thicknessNm ?? 220} set={thicknessNm => update({ thicknessNm })} />
          <Num label="区域宽 (μm)" value={config.widthUm} set={widthUm => update({ widthUm })} />
          <Num label="区域高 (μm)" value={config.heightUm} set={heightUm => update({ heightUm })} />
          <Num label="最小特征 (nm)" value={config.minFeatureNm ?? 100} set={minFeatureNm => update({ minFeatureNm })} />
        </div>
      </Panel>
      <Panel title="全局网格">{mesh}</Panel>
      <Panel title="求解设置">
        <Field label="求解模式"><select value={mode} onChange={e => changeMode(e.target.value as DeviceConfig['mode'])}>
          <option value="forward">正向仿真</option><option value="topology">拓扑优化</option>
          <option value="geometry">几何优化</option><option value="joint">联合优化</option>
        </select></Field>
        {geometry && <p className={muted}>{variables.length ? `已选 ${variables.length} 个变量，切换至正向或拓扑将清空变量。` : '请在波导中添加控制点并选择变量。'}</p>}
        {mode !== 'forward' && !objectives.length && <p className={muted}>逆向设计需要至少一个目标。</p>}
        <div className={pair}>
          <Num label="迭代次数" disabled={mode === 'forward'} value={config.iterations ?? 0} set={iterations => update({ iterations })} />
          <Num label="学习率" value={config.learningRate ?? 0.025} set={learningRate => update({ learningRate })} />
          <Num label="密度下界" value={config.densityLower ?? 0} set={densityLower => update({ densityLower })} />
          <Num label="密度上界" value={config.densityUpper ?? 1} set={densityUpper => update({ densityUpper })} />
          <Num label="随机种子" value={config.seed ?? 42} set={seed => update({ seed })} />
        </div>
      </Panel>
    </div>;
  }

  if (section === 'ports') return <div className={stack}>
    {ports.map((port, i) => {
      const uses = [...cases.flatMap(c => c.inputs), ...objectives.flatMap(o => o.outputs)].filter(c => c.port === port.id);
      const referenced = uses.length || guides.some(g => g.start === port.id || g.end === port.id);
      const reason = referenced ? '已被引用，请先解除关联' : (port.side === 'left' ? left : right).length === 1 ? '每侧至少保留一个端口' : '';
      function change(patch: Partial<Port>) {
        const next = { ...port, ...patch };
        const list = replace(ports, i, next);
        if (next.id === port.id) return update({ ports: list });
        const rename = (id: string) => id === port.id ? next.id : id;
        const link = <T extends Channel>(c: T) => ({ ...c, port: rename(c.port) });
        update({ ports: list, guides: guides.map(g => ({ ...g, start: rename(g.start), end: rename(g.end) })),
          cases: cases.map(c => ({ ...c, inputs: c.inputs.map(link) })), objectives: objectives.map(o => ({ ...o, outputs: o.outputs.map(link) })) });
      }
      return <Panel key={i} title={`端口 ${i + 1}`} action={<Delete label={`端口 ${port.id}`} reason={reason} onClick={() => update({ ports: remove(ports, i) })} />}>
        <div className={pair}>
          <Id value={port.id} items={ports} set={id => change({ id })} />
          <Field label="方向"><select title={reason} disabled={!!reason} value={port.side} onChange={e => change({ side: e.target.value as Port['side'] })}>
            <option value="left">左 · 输入</option><option value="right">右 · 输出</option>
          </select></Field>
          <Num label="中心 (nm)" value={port.centerNm} set={centerNm => change({ centerNm })} />
          <Num label="宽度 (nm)" value={port.widthNm} set={widthNm => change({ widthNm })} />
        </div>
        <div className={row}><span className={muted}>支持模式</span>{(['TE0', 'TE1'] as const).map(m => {
          const checked = port.modes.includes(m);
          const lock = uses.some(c => c.mode === m) ? '模式已被引用' : checked && port.modes.length === 1 ? '至少保留一个模式' : '';
          return <label key={m} title={lock} className={check}><input type="checkbox" checked={checked} disabled={!!lock}
            onChange={() => change({ modes: checked ? port.modes.filter(x => x !== m) : [...port.modes, m] })} />{m}</label>;
        })}</div>
        {reason && <p className={muted}>{reason}</p>}
      </Panel>;
    })}
    <div className={pair}>{(['left', 'right'] as const).map(side => <Add key={side} disabled={ports.length >= 64} onClick={() => {
      const id = nextId(ports, side === 'left' ? 'in' : 'out');
      const centers = [0, ...(side === 'left' ? left : right).map(p => p.centerNm), config.heightUm * 1000].sort((a, b) => a - b);
      let gap = 0;
      for (let j = 1; j < centers.length - 1; j++) if (centers[j + 1] - centers[j] > centers[gap + 1] - centers[gap]) gap = j;
      update({ ports: [...ports, { id, side, centerNm: (centers[gap] + centers[gap + 1]) / 2, widthNm: 450, modes: ['TE0'] }] });
    }}>{side === 'left' ? '输入端口' : '输出端口'}</Add>)}</div>
  </div>;

  if (section === 'guides') return <div className={stack}>
    <p className={muted}>{geometry ? '勾选要优化的参数并设置上下界，单位为 nm。' : '切换至几何或联合优化后可选取变量。'}</p>
    {guides.map((guide, i) => {
      const { points } = guide;
      const change = (patch: Partial<Guide>, next = variables) => update({ guides: replace(guides, i, { ...guide, ...patch }), variables: next });
      const end = right.find(p => p.id === guide.end);
      const start = left.find(p => p.id === guide.start);
      const xs = [0, ...points.map(p => p.xNm), config.widthUm * 1000];
      let slot = 0;
      for (let j = 1; j < xs.length - 1; j++) {
        if (xs[j + 1] - xs[j] > xs[slot + 1] - xs[slot]) slot = j;
      }
      const before = points[slot - 1] ?? start;
      const after = points[slot] ?? end;
      const full = xs[slot + 1] - xs[slot] < 2 * config.gridNm;
      return <Panel key={i} title={`波导 ${i + 1}`} action={<Delete label={`波导 ${guide.id}`} onClick={() => update({ guides: remove(guides, i), variables: variables.filter(v => v.guide !== guide.id) })} />}>
        <Id value={guide.id} items={guides} set={id => change({ id }, variables.map(v => v.guide === guide.id ? { ...v, guide: id } : v))} />
        <div className={pair}>{(['start', 'end'] as const).map(key => <Field key={key} label={key === 'start' ? '起点' : '终点'}>
          <select value={guide[key]} onChange={e => change({ [key]: e.target.value })}>{(key === 'start' ? left : right).map(p => <option key={p.id}>{p.id}</option>)}</select>
        </Field>)}</div>
        {points.map((point, j) => {
          const edit = (patch: Partial<ControlPoint>) => change({ points: replace(points, j, { ...point, ...patch }) });
          return <div key={j} className="space-y-2 border-t pt-2">
            <div className={row}>控制点 {j + 1} · nm<Delete label={`控制点 ${j + 1}`} onClick={() => change({ points: remove(points, j) },
              variables.filter(v => v.guide !== guide.id || v.point !== j).map(v => v.guide === guide.id && v.point > j ? { ...v, point: v.point - 1 } : v))} /></div>
            <div className="grid grid-cols-3 gap-1.5">
              <Num label="横坐标" value={point.xNm} set={xNm => edit({ xNm })} />
              <Num label="中心" value={point.centerNm} set={centerNm => edit({ centerNm })} />
              <Num label="宽度" value={point.widthNm} set={widthNm => edit({ widthNm })} />
            </div>
            {geometry && (['widthNm', 'centerNm'] as const).map(parameter => {
              const index = variables.findIndex(v => v.guide === guide.id && v.point === j && v.parameter === parameter);
              const variable = variables[index];
              const bound = (patch: Partial<Variable>) => update({ variables: replace(variables, index, { ...variable, ...patch }) });
              return <div key={parameter} className="grid grid-cols-[auto_1fr_1fr] items-center gap-2">
                <label className={check}><input type="checkbox" checked={!!variable} onChange={() => update({ variables: variable ? remove(variables, index) : [...variables, variableFor(guide, j, parameter)] })} />{parameter === 'widthNm' ? '宽度' : '中心'}</label>
                {variable && <><Num label="下界" value={variable.lower} set={lower => bound({ lower })} /><Num label="上界" value={variable.upper} set={upper => bound({ upper })} /></>}
              </div>;
            })}
          </div>;
        })}
        <Add disabled={!before || !after || full || points.length >= 128} onClick={() => {
          if (!before || !after) return;
          const point = { xNm: (xs[slot] + xs[slot + 1]) / 2, centerNm: (before.centerNm + after.centerNm) / 2,
            widthNm: (before.widthNm + after.widthNm) / 2 };
          change({ points: [...points.slice(0, slot), point, ...points.slice(slot)] },
            variables.map(v => v.guide === guide.id && v.point >= slot ? { ...v, point: v.point + 1 } : v));
        }}>{full ? '网格间距不足' : '添加控制点'}</Add>
      </Panel>;
    })}
    <Add disabled={!left.length || !right.length || guides.length >= 64} onClick={() => update({ guides: [...guides, { id: nextId(guides, 'g'), start: left[0].id, end: right[0].id, points: [] }] })}>添加波导</Add>
  </div>;

  if (section === 'cases') return <div className={stack}>
    {cases.map((item, i) => {
      const referenced = objectives.some(o => o.case === item.id);
      const reason = referenced ? '目标正在使用该工况' : cases.length === 1 ? '至少保留一个工况' : '';
      return <Panel key={i} title={`工况 ${i + 1}`} action={<Delete label={`工况 ${item.id}`} reason={reason} onClick={() => update({ cases: remove(cases, i) })} />}>
        <CaseFields ports={ports} value={item} items={cases} onChange={next => update({ cases: replace(cases, i, next),
          objectives: objectives.map(o => o.case === item.id ? { ...o, case: next.id } : o) })} />
        {referenced && <p className={muted}>{reason}</p>}
      </Panel>;
    })}
    <Add disabled={!left.length || cases.length >= 64} onClick={() => update({ cases: [...cases, { id: nextId(cases, 'case'), wavelength: 1550, normalization: 'incident',
      inputs: [{ ...channels(ports, 'left')[0], amplitude: 1, phaseDeg: 0 }] }] })}>添加工况</Add>
  </div>;

  return <div className={stack}>
    <p className={muted}>功率、比例和容差使用小数，0.55 表示 55%。功率目标按所选通道求和，分光比例按通道顺序填写。</p>
    {objectives.map((goal, i) => <Goal key={i} goal={goal} index={i} items={objectives} cases={cases} all={outputs}
      change={next => update({ objectives: replace(objectives, i, next) })}
      action={<Delete label={`目标 ${goal.id}`} reason={mode !== 'forward' && objectives.length === 1 ? '逆向设计至少保留一个目标' : ''} onClick={() => update({ objectives: remove(objectives, i) })} />} />)}
    <Add disabled={!cases.length || !outputs.length || objectives.length >= 256} onClick={() => update({ objectives: [...objectives, {
      id: nextId(objectives, 'goal'), case: cases[0].id, kind: 'min', target: 0.9, outputs: [outputs[0]], tolerance: 0, weight: 1,
    }] })}>添加目标</Add>
  </div>;
}

function Goal({ goal, index, items, cases, all, action, change }: {
  goal: Objective; index: number; items: Objective[]; cases: OperatingCase[]; all: Channel[]; action: ReactNode; change: (next: Objective) => void;
}) {
  const { kind, outputs, ratios = [] } = goal;
  const ratio = kind === 'ratio';
  const next = available(all, outputs)[0];
  const update = (patch: Partial<Objective>) => change({ ...goal, ...patch });
  const equal = (list: Channel[]) => list.map(() => 1 / list.length);
  function changeKind(kind: Objective['kind']) {
    if (kind === 'ratio') {
      const list = outputs.length < 2 ? [...outputs, next] : outputs;
      update({ kind, outputs: list, ratios: equal(list), target: undefined, threshold: undefined });
    } else {
      update({ kind, ratios: undefined, target: goal.target ?? (kind === 'max' ? 0.1 : 0.9), threshold: kind === 'target' ? undefined : goal.threshold });
    }
  }
  const total = ratios?.reduce((sum, r) => sum + r, 0) ?? 0;
  return <Panel title={`目标 ${index + 1}`} action={action}>
    <div className={pair}>
      <Id items={items} value={goal.id} set={id => update({ id })} />
      <Field label="关联工况"><select value={goal.case} onChange={e => update({ case: e.target.value })}>{cases.map(c => <option key={c.id}>{c.id}</option>)}</select></Field>
      <Field label="目标类型"><select value={kind} onChange={e => changeKind(e.target.value as Objective['kind'])}>
        <option value="min">功率下限</option><option value="max">功率上限</option><option value="target">指定功率</option><option disabled={all.length < 2} value="ratio">分光比例</option>
      </select></Field>
      {!ratio && <Num label="目标功率" value={goal.target ?? 0} set={target => update({ target })} />}
      <Num label="权重" value={goal.weight ?? 1} set={weight => update({ weight })} />
      <Num label="容差" value={goal.tolerance ?? 0} set={tolerance => update({ tolerance })} />
    </div>
    {(kind === 'min' || kind === 'max') && <div className={pair}>
      <label className={check}><input type="checkbox" checked={goal.threshold != null} onChange={e => update({ threshold: e.target.checked ? 0.5 : undefined })} />启用判决</label>
      {goal.threshold != null && <Num label="判决阈值" value={goal.threshold} set={threshold => update({ threshold })} />}
    </div>}
    <div className="space-y-1.5 border-t pt-2">
      <div className={row}>输出通道{ratio && <button type="button" className="text-accent-foreground" onClick={() => update({ ratios: equal(outputs) })}>均分比例</button>}</div>
      {outputs.map((_, j) => <div key={j} className={row}>
        <ChannelSelect label={`输出通道 ${j + 1}`} all={all} used={outputs} index={j} set={c => update({ outputs: replace(outputs, j, c) })} />
        {ratio && <div className="w-20 shrink-0"><Num label={`比例 ${j + 1}`} value={ratios[j]} set={r => update({ ratios: replace(ratios, j, r) })} /></div>}
        <Delete label={`输出 ${j + 1}`} reason={outputs.length <= (ratio ? 2 : 1) ? '需保留最少输出通道' : ''} onClick={() => {
          const rest = remove(outputs, j);
          const weights = remove(ratios ?? [], j);
          const sum = weights.reduce((a, b) => a + b, 0);
          update({ outputs: rest, ratios: ratio ? (sum ? weights.map(r => r / sum) : equal(rest)) : undefined });
        }} />
      </div>)}
      {ratio && <p className={Math.abs(total - 1) > 1e-9 ? 'text-warning' : muted}>比例合计 {Number(total.toPrecision(10))} / 1</p>}
      <Add disabled={!next} onClick={() => update({ outputs: [...outputs, next], ratios: ratio ? [...ratios, 0] : undefined })}>添加输出</Add>
    </div>
  </Panel>;
}
