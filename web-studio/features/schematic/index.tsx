'use client';

import { useState, type PointerEvent } from 'react';
import Link from 'next/link';
import { ArrowUpRight, ChevronLeft, Maximize, Minus, Plus } from 'lucide-react';
import type { ChipConfig } from '@/lib/contracts/generated';
import { bySide, curve, join, locate, move, nodeWidth as width, occupied, owner, schematicLayout, type Point } from './net';
import s from './schematic.module.css';

type Props = {
  config: ChipConfig; onChange: (c: ChipConfig) => void;
  selection: string; onSelect: (leafOrNodePath: string) => void;
  onDesign?: (instance:string)=>void;
  path: string[]; powers: Record<string, number>; editing: boolean; preview?: boolean;
};
const initial = { x: 0, y: 0, zoom: 1 };
type Drag = { id?: string; start: Point; origin: Point; scale: number; current: Point };
const fmt = (n: number) => Number.isFinite(n) ? Number(n.toPrecision(3)).toString() : '';

export function Schematic({ config, onChange, selection, onSelect, path, powers, editing, onDesign, preview }: Props) {
  const [views, setViews] = useState<Record<string, typeof initial>>({});
  const [drag, setDrag] = useState<Drag>();
  const d = config.design;
  const { circuit: c, selected, prefix } = locate(d, selection);
  if (!c) return <div className={s.root}>缺少根电路 {d.root}</div>;
  const view = views[prefix] ?? initial;
  const setView = (v: typeof initial) => setViews({ ...views, [prefix]: v });
  const select = onSelect;
  function enter(key: string) {
    const node = locate(d, key).selected;
    if (d.circuits.some(item => item.id === node?.ref)) select(`${key}/`);
  }
  const used = occupied(c);
  const { nodes, pins, left, right, top, bottom } = schematicLayout(config, c, prefix, drag);
  const boxWidth = (right - left) / view.zoom;
  const boxHeight = (bottom - top) / view.zoom;
  const pan = drag && !drag.id ? drag.current : view;
  const box = [(left + right - boxWidth) / 2 - pan.x, (top + bottom - boxHeight) / 2 - pan.y, boxWidth, boxHeight].join(' ');
  function begin(e: PointerEvent<SVGSVGElement>, origin: Point, id?: string) {
    if (e.button !== 0 || drag) return;
    const scale = e.currentTarget.getScreenCTM()?.a ?? 1;
    (e.target as Element).setPointerCapture(e.pointerId);
    setDrag({ id, start: { x: e.clientX, y: e.clientY }, origin, current: origin, scale });
  }
  const selectedKey = selected && join(prefix, selected.id);
  const selectedPort = selection;
  const sub = d.circuits.find(item => item.id === selected?.ref);
  const model = selectedKey && d.models.find(item => item.id === (d.overrides[selectedKey] ?? selected?.ref));
  const power = (endpoint: string) => powers[join(prefix, endpoint)];
  const isSelectedPort = (endpoint: string) => join(prefix, endpoint) === selectedPort;
  const active = (value: number) => Number.isFinite(value) && value > 0;
  const hasData = [...pins.keys()].some(k => Number.isFinite(power(k)));
  const segments = prefix ? prefix.split('/') : [];
  return <div className={`${s.root} ${preview ? s.preview : ''}`}>
    <section className={s.stage}>
      {!preview && <header className={s.bar}>
        {prefix && <button title="返回上层" onClick={() => select(prefix)}><ChevronLeft size={15} />返回</button>}
        <nav><button onClick={() => select('')}>顶层 · {d.root}</button>{segments.map((id, i) => <button key={i} onClick={() => select(segments.slice(0, i + 1).join('/') + '/')}>/ {id}</button>)}</nav>
        {sub && selectedKey && <button className={s.enter} onClick={() => enter(selectedKey)}>进入 {sub.id}<ArrowUpRight size={14} /></button>}
        <button title="缩小" onClick={() => setView({ ...view, zoom: Math.max(.35, view.zoom / 1.25) })}><Minus size={14} /></button>
        <button title="适应画布" onClick={() => setView(initial)}><Maximize size={14} /></button>
        <button title="放大" onClick={() => setView({ ...view, zoom: Math.min(6, view.zoom * 1.25) })}><Plus size={14} /></button>
      </header>}
      <svg className={s.canvas} aria-label={`${c.id} 原理图`} viewBox={box}
        onPointerDown={e => {
          const key = (e.target as Element).closest('[data-node]')?.getAttribute('data-node');
          const node = nodes.find(n => n.key === key);
          if (node && editing) begin(e, node.base, node.key);
          else if (!node) begin(e, view);
        }} onPointerMove={e => {
          if (drag) setDrag({ ...drag, current: { x: drag.origin.x + (e.clientX - drag.start.x) / drag.scale, y: drag.origin.y + (e.clientY - drag.start.y) / drag.scale } });
        }} onPointerCancel={() => setDrag(undefined)} onPointerUp={() => {
          if (drag && drag.current !== drag.origin) {
            if (drag.id && editing) onChange(move(config, drag.id, drag.current));
            else if (!drag.id) setView({ ...view, ...drag.current });
          }
          setDrag(undefined);
        }}>
        {!nodes.length && <text x={(left + right) / 2} y={(top + bottom) / 2} textAnchor="middle" style={{fontSize: 10}}>{editing ? '从工程树添加第一个实例' : '当前电路没有实例'}</text>}
        {c.links.map(l => {
          const a = pins.get(l.source), b = pins.get(l.target);
          if (!a || !b) return null;
          const index = path.indexOf(join(prefix, owner(l.source)));
          const target = index >= 0 && path[index + 1] === join(prefix, owner(l.target));
          const value = power(l.source);
          return <g key={l.id}><title>{`${l.source} → ${l.target} ${fmt(value)}`}</title>
            <path d={curve(a, b)} className={s.wire} data-lit={active(value)} strokeWidth={active(value) ? 1.5 + 2 * Math.min(1, Math.sqrt(value)) : 1.6} />
            {target && <path d={curve(a, b)} className={s.target} transform="translate(0 -5)" />}
          </g>;
        })}
        {['in', 'out'].map(side => {
          const ports = bySide(c.ports, side);
          const input = side === 'in';
          return ports.map((port, i) => {
            const key = c.bindings[port.id];
            const pin = pins.get(key);
            const end = { x: input ? left + 64 : right - 64, y: top + (bottom - top) * (i + .5) / ports.length };
            const value = power(key);
            return <g key={port.id}>
              {pin && <path className={s.wire} data-lit={active(value)} d={input ? curve(end, pin) : curve(pin, end)} strokeWidth={active(value) ? 3 : 1.6} />}
              <g role={preview ? undefined : 'button'} tabIndex={preview ? undefined : 0} aria-label={join(prefix, port.id)} onKeyDown={e => { if (key && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(join(prefix, key)); } }} onClick={() => { if (key) select(join(prefix, key)); }}>
                <circle {...{ cx: end.x, cy: end.y }} r={isSelectedPort(key) ? 5 : 3} fill={!pin ? '#efb875' : active(value) ? '#73baff' : '#939db2'} stroke={isSelectedPort(key) ? '#d8d0ff' : undefined} />
                <text textAnchor={input ? 'end' : 'start'} x={end.x + (input ? -9 : 9)} y={end.y + 4}>{port.id}</text>
              </g>
              <text className={s.power} textAnchor={input ? 'end' : 'start'} x={end.x + (input ? -9 : 9)} y={end.y + 19}>{pin ? fmt(value) : '悬空'}</text>
            </g>;
          });
        })}
        {nodes.map(({ item, key, def, point, height, ports }) => {
          const route = path.includes(key);
          const child = def && 'instances' in def;
          return <g key={key} data-node={key} data-replaced={Object.keys(d.overrides).some(id => id === key || id.startsWith(`${key}/`)) || undefined} className={s.node} role={preview ? undefined : 'button'} aria-label={`${key} ${item.ref}`} tabIndex={preview ? undefined : 0}
            onClick={() => select(key)} onDoubleClick={() => enter(key)} onKeyDown={e => {
              if (e.key === 'Enter' && child) enter(key);
              else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); select(key); }
            }}>
            <title>{`${key} · ${item.name || item.ref}${child ? ' · 双击进入' : ''}`}</title>
            <rect x={point.x} y={point.y} width={width} height={height} rx={9} fill={selectedKey === key ? '#302b51' : '#182130'} stroke={selectedKey === key ? '#ccc3ff' : route ? '#b0a2ff' : '#59677f'} strokeWidth={selectedKey === key ? 2.5 : 1.4} />
            {route && <path className={s.target} d={`M${point.x + 12},${point.y - 5}h100`} />}
            <text x={point.x + width / 2} y={point.y + height / 2 - 3} textAnchor="middle" fontWeight="600">{(item.name || item.id).slice(0, 9)}</text>
            <text className={s.kind} x={point.x + width / 2} y={point.y + height / 2 + 15} textAnchor="middle">{def ? def.id.slice(0, 10) : '缺少模型'}{child && ' ›'}</text>
            {ports.map(p => {
              const endpoint = `${item.id}.${p.id}`;
              const { x, y } = pins.get(endpoint)!;
              const value = power(endpoint);
              return <g key={p.id} role={preview ? undefined : 'button'} tabIndex={preview ? undefined : 0} aria-label={join(prefix, endpoint)} onClick={event => { event.stopPropagation(); select(join(prefix, endpoint)); }}>
                <title>{`${join(prefix, endpoint)} · ${fmt(value) || '未计算'}`}</title>
                <circle cx={x} cy={y} r={isSelectedPort(endpoint) ? 6 : 4.2} stroke={isSelectedPort(endpoint) ? '#d8d0ff' : '#101726'} strokeWidth={isSelectedPort(endpoint) ? 2 : 1} fill={!used.has(endpoint) ? '#efb875' : active(value) ? '#73baff' : '#9aa9bf'} />
                {p.direction === 'out' && <text x={x + 6} y={y - 9} className={s.power}>{fmt(value)}</text>}
              </g>;
            })}
          </g>;
        })}
      </svg>
      {!preview && <footer className={s.bar}>
        {path.some(key => nodes.some(n => n.key === key)) && <span className={s.legend}>目标路径</span>}
        <span className={hasData ? s.actual : undefined}>{hasData ? '实算端口功率' : prefix && path.length ? '路由测试仅记录顶层端口功率' : '暂无端口功率'}</span>
        {model && <span>{model.kind === 'extracted' ? '提取' : '解析'}模型 · 无局部场</span>}
        {!onDesign && <Link href="/device/new">单器件实验 <ArrowUpRight size={13} /></Link>}
      </footer>}
    </section>
  </div>;
}
