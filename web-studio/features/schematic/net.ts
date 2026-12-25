import type { ChipConfig, ChipDesign, ChipPort, Circuit } from '@/lib/contracts/generated';

export const join = (prefix: string, id: string) => prefix ? `${prefix}/${id}` : id;
export const owner = (endpoint: string) => endpoint.split('.')[0];
export const occupied = (c: Circuit) => new Set([...Object.values(c.bindings), ...c.links.flatMap(l => [l.source, l.target])]);
export const definition = (d: ChipDesign, id: string) => d.circuits.find(c => c.id === id) ?? d.models.find(m => m.id === id);
export function nextId(items: { id: string }[], stem: string) {
  const used = new Set(items.map(item => item.id));
  let i = 1;
  while (used.has(stem + i)) i++;
  return stem + i;
}

export function locate(d: ChipDesign, selection: string) {
  let circuit = d.circuits.find(c => c.id === d.root);
  let prefix = '';
  const parts = owner(selection).split('/');
  const id = parts.pop();
  for (const part of parts) {
    const ref = circuit?.instances.find(i => i.id === part)?.ref;
    const child = d.circuits.find(c => c.id === ref);
    if (!child) break;
    circuit = child;
    prefix = join(prefix, part);
  }
  return { circuit, prefix, selected: circuit?.instances.find(i => i.id === id && join(prefix, i.id) === owner(selection)) };
}

export function canInsert(d: ChipDesign, parent: string, ref: string, seen = new Set<string>()): boolean {
  if (ref === parent) return false;
  if (seen.has(ref)) return true;
  seen.add(ref);
  return !d.circuits.find(c => c.id === ref)?.instances.some(i => !canInsert(d, parent, i.ref, seen));
}

export type Point = { x: number; y: number };
export function positions(config: ChipConfig) {
  const raw = config.view.schematic;
  return raw && typeof raw === 'object' ? raw as Record<string, Point> : {};
}
export const nodeWidth = 124;
export function bySide(ports: ChipPort[], side: string) { return ports.filter(p => p.direction === side); }
export function curve(a: Point, b: Point) {
  const dx = Math.max(34, (b.x - a.x) / 2);
  return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
}

export function schematicLayout(config: ChipConfig, c: Circuit, prefix = '', drag?: { id?: string; current: Point }) {
  const saved = positions(config);
  const d = config.design;
  const mzi = c.instances.some(i => i.id === 'c1') && c.instances.some(i => i.id === 'c2');
  const benes = c.instances.some(i => /^s[1-6]$/.test(i.id));
  let nextSlot = mzi || benes ? 6 : 0;
  const pins = new Map<string, Point>();
  const nodes = c.instances.map(item => {
    const key = join(prefix, item.id);
    const def = definition(d, d.overrides[key] ?? item.ref);
    const ports = def?.ports ?? [];
    const rows = Math.max(bySide(ports, 'in').length, bySide(ports, 'out').length, 2);
    const special = mzi ? ['c1', 'p', 'w', 'c2'].indexOf(item.id) : -1;
    const slot = benes && /^s[1-6]$/.test(item.id) ? Number(item.id[1]) - 1 : special < 0 ? nextSlot++ : 0;
    const fallback = special >= 0 ? { x: [0, 228, 228, 456][special], y: [62, 0, 124, 62][special] }
      : { x: Math.floor(slot / 2) * 228, y: (slot % 2) * 132 };
    const pos = saved[key];
    const base = Number.isFinite(pos?.x) && Number.isFinite(pos?.y) ? pos : fallback;
    const point = drag?.id === key ? drag.current : base;
    const height = rows * 36 + 12;
    for (const side of ['in', 'out']) {
      const contacts = bySide(ports, side);
      contacts.forEach((port, i) => pins.set(`${item.id}.${port.id}`, {
        x: point.x + (side === 'in' ? 0 : nodeWidth), y: point.y + height * (i + .5) / contacts.length,
      }));
    }
    return { item, key, def, ports, base, point, height };
  });
  const left = Math.min(...nodes.map(n => n.base.x), 0) - 116;
  const right = Math.max(...nodes.map(n => n.base.x + nodeWidth), nodeWidth) + 116;
  const top = Math.min(...nodes.map(n => n.base.y), 0) - 24;
  const bottom = Math.max(...nodes.map(n => n.base.y + n.height), 84, ...['in', 'out'].map(side => bySide(c.ports, side).length * 44)) + 24;
  return { nodes, pins, left, right, top, bottom };
}

export function move(config: ChipConfig, path: string, point: Point): ChipConfig {
  return { ...config, view: { ...config.view, schematic: { ...positions(config), [path]: point } } };
}

export function replaceCircuit(config: ChipConfig, circuit: Circuit): ChipConfig {
  return { ...config, design: { ...config.design, circuits: config.design.circuits.map(c => c.id === circuit.id ? circuit : c) } };
}

// A definition can occur at several paths. Rewrite every affected occurrence against the old hierarchy.
export function regroup(config: ChipConfig, c: Circuit, ids: string[], group?: string) {
  const { design, control } = config;
  const inside = (endpoint: string) => ids.includes(owner(endpoint));
  const internal = c.links.filter(l => inside(l.source) && inside(l.target));
  const sub: Circuit = { id: group ?? '', instances: c.instances.filter(i => inside(i.id)), links: internal, bindings: {}, ports: [] };
  const boundary = new Map<string, string>();
  if (group) {
    const used = new Set(internal.flatMap(l => [l.source, l.target]));
    for (const instance of sub.instances) {
      for (const port of definition(design, instance.ref)?.ports ?? []) {
        const endpoint = `${instance.id}.${port.id}`;
        if (used.has(endpoint)) continue;
        const id = nextId(sub.ports, port.direction.toUpperCase());
        sub.ports.push({ ...port, id });
        sub.bindings[id] = endpoint;
        boundary.set(endpoint, `${group}.${id}`);
      }
    }
  }
  const rewrite = (endpoint: string) => boundary.get(endpoint) ?? endpoint;
  const parent: Circuit = {
    ...c, instances: c.instances.filter(i => !inside(i.id)),
    links: c.links.filter(l => !inside(l.source) && !inside(l.target) || group && !internal.includes(l))
      .map(l => ({ ...l, source: rewrite(l.source), target: rewrite(l.target) })),
    bindings: Object.fromEntries(Object.entries(c.bindings).filter(([, value]) => group || !inside(value)).map(([key, value]) => [key, rewrite(value)])),
  };
  if (group) parent.instances.push({ id: group, ref: group, name: '', params: {} });
  function remap(path: string) {
    let ref = design.root;
    const parts = path.split('/');
    for (const [i, id] of parts.entries()) {
      if (ref === c.id && ids.includes(id)) {
        if (!group) return '';
        parts.splice(i, 0, group);
        break;
      }
      const item = design.circuits.find(circuit => circuit.id === ref)?.instances.find(instance => instance.id === id);
      if (!item) break;
      ref = item.ref;
    }
    return parts.join('/');
  }
  function rekey<T>(values: Record<string, T>) {
    return Object.fromEntries(Object.entries(values).flatMap(([key, v]) => remap(key) ? [[remap(key), v] as const] : []));
  }
  const next = replaceCircuit(config, parent);
  if (group) next.design.circuits.push(sub);
  next.design.overrides = rekey(design.overrides);
  next.design.switches = design.switches.map(remap).filter(Boolean);
  next.control = { ...control, phases: rekey(control.phases) };
  if (next.design.switches.length !== design.switches.length) {
    next.control.word = '';
    next.control.table = {};
  }
  if (config.view.schematic) next.view = { ...config.view, schematic: rekey(positions(config)) };
  return next;
}

export function endpoints(design: ChipDesign, c: Circuit) {
  return c.instances.flatMap(i => definition(design, i.ref)?.ports.map(p => ({ ...p, key: `${i.id}.${p.id}` })) ?? []);
}

export function canSeedInput(config: ChipConfig, c: Circuit) {
  return c.id === config.design.root && config.test.mode === 'single' &&
    !c.ports.some(p => p.direction === 'in') && !Object.keys(config.test.inputs).length;
}

export function addPorts(config: ChipConfig, c: Circuit, direction?: ChipPort['direction']) {
  const used = occupied(c);
  const free = endpoints(config.design, c).filter(p => !used.has(p.key));
  const ports = [...c.ports];
  const bindings = { ...c.bindings };
  function create(side: ChipPort['direction'], mode: ChipPort['mode']) {
    const port = { id: nextId(ports, side.toUpperCase()), direction: side, mode };
    ports.push(port);
    return port;
  }
  if (direction) {
    const endpoint = free.find(p => p.direction === direction);
    const port = create(direction, endpoint?.mode ?? 'TE0');
    if (endpoint) bindings[port.id] = endpoint.key;
  } else {
    if (!free.length) return config;
    for (const endpoint of free) {
      const port = c.ports.find(p => !bindings[p.id] && p.direction === endpoint.direction && p.mode === endpoint.mode)
        ?? create(endpoint.direction, endpoint.mode);
      bindings[port.id] = endpoint.key;
    }
  }
  const next = replaceCircuit(config, { ...c, ports, bindings });
  const firstInput = ports.find(p => p.direction === 'in');
  if (firstInput && canSeedInput(config, c)) {
    next.test = { ...config.test, inputs: { [firstInput.id]: { re: 1, im: 0 } } };
  }
  return next;
}

export function removePort(config: ChipConfig, c: Circuit, id: string) {
  const next = replaceCircuit(config, { ...c, ports: c.ports.filter(p => p.id !== id), bindings: { ...c.bindings } });
  next.design.circuits = next.design.circuits.map(parent => {
    const removed = new Set(parent.instances.filter(i => i.ref === c.id).map(i => `${i.id}.${id}`));
    return { ...parent, links: parent.links.filter(l => !removed.has(l.source) && !removed.has(l.target)),
      bindings: Object.fromEntries(Object.entries(parent.bindings).filter(([key, value]) => !(parent.id === c.id && key === id) && !removed.has(value))) };
  });
  if (c.id === config.design.root) {
    next.test = { ...config.test, inputs: { ...config.test.inputs } };
    delete next.test.inputs[id];
  }
  return next;
}
