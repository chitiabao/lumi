import type { ChipConfig, DeviceConfig } from '@/lib/contracts/generated';
import { definition, owner, type Point } from '../schematic/net';
import styles from './settings.module.css';

function DevicePreview({ config }: { config: DeviceConfig }) {
  const { widthUm, heightUm, ports, guides = [] } = config;
  if (!(widthUm > 0 && heightUm > 0)) return <p>请设置有效的设计区尺寸</p>;
  const scale = Math.min(280 / widthUm, 208 / heightUm) / 1000;
  const w = widthUm * 1000 * scale, h = heightUm * 1000 * scale;
  const y = (nm: number) => h - nm * scale;
  const paths = guides.flatMap(guide => {
    const start = ports.find(p => p.side === 'left' && p.id === guide.start);
    const end = ports.find(p => p.side === 'right' && p.id === guide.end);
    if (!start || !end) return [];
    const points = [{ ...start, xNm: 0 }, ...guide.points, { ...end, xNm: widthUm * 1000 }];
    if (points.some((p, i) => p.widthNm <= 0 || (i && p.xNm <= points[i - 1].xNm))) return [];
    function edge(sign: number) {
      const side = sign === 1 ? points : [...points].reverse();
      return side.map((p, i) => {
        const x = p.xNm * scale, cy = y(p.centerNm + sign * p.widthNm / 2);
        if (!i) return `${sign === 1 ? 'M' : 'L'}${x} ${cy}`;
        const prev = side[i - 1], dx = (p.xNm - prev.xNm) * scale / 3;
        return `C${x - 2 * dx} ${y(prev.centerNm + sign * prev.widthNm / 2)} ${x - dx} ${cy} ${x} ${cy}`;
      }).join(' ');
    }
    return <g key={guide.id}>
      <title>{guide.id} · {start.id} → {end.id}</title>
      <path d={`${edge(1)} ${edge(-1)} Z`} fill="var(--wave-selected)" stroke="var(--chart-1)" />
      {guide.points.map((p, i) => <circle key={i} cx={p.xNm * scale} cy={y(p.centerNm)} r={3} fill="var(--chart-2)" />)}
    </g>;
  });
  return <>
    <svg role="img" aria-label="器件设计区与端口" viewBox={`-88 -18 ${w + 176} ${h + 36}`}>
      <rect width={w} height={h} fill="var(--panel)" stroke="var(--canvas-line)" strokeDasharray="5 4" />
      {paths}
      {ports.map(p => {
        const left = p.side === 'left', cy = y(p.centerNm), size = p.widthNm * scale;
        return <g key={p.id}>
          <title>{p.id} · 中心 {p.centerNm} nm · 宽 {p.widthNm} nm</title>
          {size > 0 && <rect x={left ? -18 : w} y={cy - size / 2} width={18} height={size} fill="var(--port-fill)" stroke="var(--chart-1)" />}
          <text x={left ? -24 : w + 24} y={cy} textAnchor={left ? 'end' : 'start'} dominantBaseline="middle">{p.id}</text>
        </g>;
      })}
    </svg>
    <figcaption>{widthUm} × {heightUm} μm · {config.gridNm} nm 网格
      {!paths.length && (guides.length ? ' · 暂无可绘制的波导' : ' · 未配置波导')}
      <div>{ports.map(p => `${p.side === 'left' ? '左' : '右'} ${p.id}（${p.centerNm} nm）`).join(' · ') || '未配置端口'}</div>
    </figcaption>
  </>;
}

function wire(a: Point, b: Point) {
  const mid = (a.x + b.x) / 2;
  return `M${a.x} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`;
}

function ChipPreview({ config }: { config: ChipConfig }) {
  const { design } = config;
  const root = design.circuits.find(c => c.id === design.root);
  if (!root) return <p>尚未配置顶层电路</p>;
  const { instances, ports, bindings, links } = root;
  const inputs = ports.filter(p => p.direction === 'in'), outputs = ports.filter(p => p.direction === 'out');
  const groups: typeof instances[] = [];
  const placed = new Set<string>();
  let remaining = instances;
  while (remaining.length) {
    const ready = remaining.filter(item => links.every(l => owner(l.target) !== item.id || placed.has(owner(l.source))));
    if (!ready.length) { groups.push(remaining); break; }
    groups.push(ready);
    ready.forEach(item => placed.add(item.id));
    remaining = remaining.filter(item => !placed.has(item.id));
  }
  const width = 156 + Math.max(1, groups.length) * 122;
  const height = Math.max(128, inputs.length * 40, outputs.length * 40, ...groups.map(g => g.length * 96));
  const pins = new Map<string, Point>();
  const nodes = groups.flatMap((group, column) => group.map((item, row) => {
    const x = 100 + column * 122, y = height * (row + .5) / group.length;
    const ref = design.overrides[item.id] ?? item.ref;
    const def = definition(design, ref);
    for (const side of ['in', 'out']) {
      const contacts = def?.ports.filter(p => p.direction === side) ?? [];
      contacts.forEach((p, i) => pins.set(`${item.id}.${p.id}`, {
        x: side === 'in' ? x : x + 78, y: y - 28 + 56 * (i + .5) / contacts.length,
      }));
    }
    return <g key={item.id}>
      <title>{item.name || item.id} · {ref}</title>
      <rect x={x} y={y - 28} width={78} height={56} rx={6} fill="var(--structure-fill)" stroke="var(--canvas-line)" />
      <text x={x + 39} y={y + 5} textAnchor="middle">{item.id}</text>
    </g>;
  }));
  return <>
    <svg role="img" aria-label="顶层电路与端口连接" viewBox={`0 0 ${width} ${height}`}>
      {links.map(link => {
        const a = pins.get(link.source), b = pins.get(link.target);
        return a && b && <path key={link.id} d={wire(a, b)} fill="none" stroke="var(--chart-1)" strokeWidth={2} />;
      })}
      {[inputs, outputs].map((side, index) => side.map((port, i) => {
        const pin = pins.get(bindings[port.id]);
        const point = { x: index ? width - 62 : 62, y: height * (i + .5) / side.length };
        return <g key={port.id}>
          {pin && <path d={wire(point, pin)} fill="none" stroke="var(--chart-1)" strokeWidth={2} />}
          <circle cx={point.x} cy={point.y} r={3} fill="var(--chart-1)" />
          <text x={index ? width - 54 : 54} y={point.y + 5} textAnchor={index ? 'start' : 'end'}>{port.id}</text>
        </g>;
      }))}
      {nodes}
      {!nodes.length && <text x={width / 2} y={height / 2} textAnchor="middle">空白电路</text>}
    </svg>
    <figcaption>{instances.length} 个实例 · {links.length} 条内部连接 · {inputs.length} 输入 / {outputs.length} 输出</figcaption>
  </>;
}

export function Preview({ config }: { config: ChipConfig | DeviceConfig }) {
  return <figure className={styles.preview}>
    {'design' in config ? <ChipPreview config={config} /> : <DevicePreview config={config} />}
  </figure>;
}
