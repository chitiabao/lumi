import { useId } from 'react';
import type { Config } from '@/features/templates/catalog';
import { bySide, curve, schematicLayout } from '@/features/schematic/net';

// 将范例的网络和波导映射到封装表面，装饰层仅用于首页轮播。
function opticalPaths(config: Config) {
  const paths: string[] = [];
  if ('design' in config) {
    const circuit = config.design.circuits.find(c => c.id === config.design.root)!;
    const { pins, nodes, left, right, bottom, top } = schematicLayout(config, circuit);
    const sx = 960 / (right - left), sy = 390 / (bottom - top);
    const pin = (id: string) => {
      const p = pins.get(id)!;
      return { x: 20 + (p.x - left) * sx, y: 15 + (p.y - top) * sy };
    };
    for (const link of circuit.links) paths.push(curve(pin(link.source), pin(link.target)));
    for (const node of nodes) {
      const start = pin(`${node.item.id}.IN1`), end = pin(`${node.item.id}.OUT1`);
      const x = start.x, w = end.x - x, y = start.y;
      if (node.item.ref === 'mzi' || node.item.ref === 'coupler') {
        const h = pin(`${node.item.id}.IN2`).y - y;
        for (const sign of [1, -1]) {
          const a = sign === 1 ? y : y + h;
          const b = a + sign * (h / 2 - 5);
          const c = node.item.ref === 'mzi' ? a - sign * 9 : b;
          paths.push(`M${x} ${a} C${x+w*.12} ${a} ${x+w*.09} ${b} ${x+w*.2} ${b} S${x+w*.32} ${c} ${x+w*.42} ${c} H${x+w*.58} C${x+w*.68} ${c} ${x+w*.68} ${b} ${x+w*.8} ${b} S${x+w*.88} ${a} ${end.x} ${a}`);
        }
      } else paths.push(curve(start, end));
    }
    const ports = ['in', 'out'].flatMap(side => bySide(circuit.ports, side).map((p, i, group) => {
      const input = side === 'in';
      const point = { x: input ? 42 : 958, y: 68 + (i + .5) * 284 / group.length };
      const target = pin(circuit.bindings[p.id]);
      paths.push(input ? curve(point, target) : curve(target, point));
      return { ...point, input, id: p.id };
    }));
    return { paths, ports };
  }
  const height = (nm: number) => 210 + (0.5 - nm / (config.heightUm * 1000)) * 326;
  const ports = config.ports.map(p => ({ id: p.id, input: p.side === 'left', x: p.side === 'left' ? 42 : 958, y: height(p.centerNm) }));
  for (const guide of config.guides ?? []) {
    const points = [ports.find(p => p.id === guide.start)!,
      ...guide.points.map(p => ({ x: 42 + 916 * p.xNm / (config.widthUm * 1000), y: height(p.centerNm) })),
      ports.find(p => p.id === guide.end)!];
    points.slice(1).forEach((p, i) => paths.push(curve(points[i], p)));
  }
  return { paths, ports };
}

export function FeaturedChip({ config }: { config: Config }) {
  const id = useId();
  const { paths, ports } = opticalPaths(config);
  const body = 'M62 4H938L988 54V366L938 416H62L12 366V54Z';
  return <svg role="img" aria-label={`${config.name} · 封装效果示意`} viewBox="-120 -88 1240 625" overflow="visible">
    <defs>
      <linearGradient id={`${id}-base`} x2=".84" y2="1">
        <stop stopColor="#0a1023"/><stop offset=".24" stopColor="currentColor" stopOpacity=".64"/>
        <stop offset=".56" stopColor="#171733"/><stop offset=".9" stopColor="#080c20"/><stop offset="1" stopColor="currentColor"/>
      </linearGradient>
      <linearGradient id={`${id}-silicon`} x2=".98" y2=".36">
        <stop stopColor="currentColor" stopOpacity=".26"/><stop offset=".33" stopColor="currentColor" stopOpacity=".06"/>
        <stop offset=".74" stopColor="currentColor" stopOpacity=".21"/><stop offset="1" stopColor="currentColor" stopOpacity=".07"/>
      </linearGradient>
      <linearGradient id={`${id}-gold`} x2="1" y2=".7">
        <stop stopColor="#985e32"/><stop offset=".35" stopColor="#ffe5a2"/><stop offset=".58" stopColor="#fff7d8"/><stop offset="1" stopColor="#b57842"/>
      </linearGradient>
      <pattern id={`${id}-pads`} width="40" height="35" patternUnits="userSpaceOnUse">
        <rect x="5" y="4" width="27" height="21" rx="3" fill={`url(#${id}-gold)`}/>
        <path d="M18 25V35" stroke="#e4c69e" strokeWidth="3"/>
      </pattern>
      <pattern id={`${id}-grid`} width="22" height="22" patternUnits="userSpaceOnUse"><path d="M0 22V0H22" fill="none" stroke="currentColor" strokeOpacity=".23"/></pattern>
      <linearGradient id={`${id}-ray`} gradientUnits="userSpaceOnUse" x1="-360" x2="10"><stop stopColor="currentColor" stopOpacity="0"/><stop offset="1" stopColor="currentColor"/></linearGradient>
      <filter id={`${id}-glow`} x="-20%" y="-60%" width="140%" height="220%"><feGaussianBlur stdDeviation="9"/></filter>
    </defs>
    <g transform="translate(500 200) rotate(-9) skewX(-23) scale(1 .84) translate(-500 -210)">
      {[48, 32, 13].map(depth => <path key={depth} d={body} transform={`translate(0 ${depth})`} fill={`url(#${id}-base)`} stroke="currentColor" strokeWidth="2" strokeOpacity=".68"/>)}
      <path d={body} fill="#090e22" stroke="currentColor" strokeWidth="3"/>
      <path d={body} fill={`url(#${id}-silicon)`}/>
      <path d={body} fill={`url(#${id}-grid)`}/>
      <rect x="40" y="25" width="920" height="370" rx="24" stroke="currentColor" strokeOpacity=".52" strokeWidth="2" fill="none"/>
      {['translate(0 29)', 'translate(0 391) scale(1 -1)'].map(transform => <g key={transform} transform={transform}>
        <rect x="100" width="800" height="35" fill={`url(#${id}-pads)`}/>
        <path d="M57 16h24m-12 -12v24M919 16h24m-12 -12v24" stroke="#eeeaff" strokeWidth="3"/>
      </g>)}
      <g id={`${id}-paths`} fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="8">
        <path d={paths.join(' ')}/>
        {ports.map(p => <g key={p.id} transform={`translate(${p.x} ${p.y}) scale(${p.input ? 1 : -1} 1)`}>
          <path d="M-400 0H0" stroke={`url(#${id}-ray)`} strokeWidth="4"/>
          <path d="M-28 -13H5L36 0L5 13H-28Z" fill="currentColor" stroke="none"/>
          <path d="M-20 -12V12M-12 -12V12M-4 -12V12" stroke="#292350" strokeWidth="3"/>
        </g>)}
      </g>
      <use href={`#${id}-paths`} filter={`url(#${id}-glow)`}/>
      <path d={paths.join(' ')} stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round"/>
      {ports.map(p => <text key={p.id} x={p.input ? 68 : 932} y={p.y - 16} fontFamily="monospace" fontSize="19" fill="#f4f3ff" textAnchor={p.input ? 'start' : 'end'}>{p.id}</text>)}
    </g>
  </svg>;
}
