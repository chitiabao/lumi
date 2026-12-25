import type { ChipConfig } from '@/lib/contracts/generated';

export function Changes({ before, after, reset }: { before: ChipConfig; after: ChipConfig; reset:boolean }) {
  const root = (c: ChipConfig) => c.design.circuits.find(x => x.id === c.design.root);
  const rows = [
    ['顶层实例', (c: ChipConfig) => root(c)?.instances.map(i => `${i.id} (${i.ref})`).join('、')],
    ['顶层连接', (c: ChipConfig) => root(c)?.links.map(l => `${l.source} → ${l.target}`).join('、')],
    ['模型', (c: ChipConfig) => c.design.models.map(m => `${m.id}@${m.version}`).join('、')],
    ['实例覆盖', (c: ChipConfig) => Object.entries(c.design.overrides).map(([path,id])=>`${path} → ${id}`).join('、')],
    ['目标排列', (c: ChipConfig) => c.control.target.join('、')],
    ['测试', (c: ChipConfig) => `${c.test.mode} · ${c.test.centerNm} nm`],
    ['插损 / 串扰上限', (c: ChipConfig) => `${c.rules.maxLossDb} / ${c.rules.maxXtDb} dB`],
  ] as const;
  return <section className="space-y-2 break-words">
    <p>{after.control.target.map((port, i) => `IN${i + 1} → OUT${port}`).join('　')}</p>
    <p className="text-warning">{reset && '替换整片草稿，保留名称。重置模型引用、控制表、测试、视图与证据。'}旧结果需重新核对。</p>
    <ul className="text-muted-foreground">{after.assumptions.map((s, i) => <li key={i}>{s}</li>)}</ul>
    <dl className="space-y-2">{rows.map(([label, read]) => {
      const from = read(before) || '无', to = read(after) || '无';
      return <div key={label}><dt className="text-muted-foreground">{label}{from === to && ' · 不变'}</dt>
        <dd>{from !== to && <span className="text-muted-foreground">{from} → </span>}{to}</dd></div>;
    })}</dl>
    <details><summary>核对完整候选网表</summary>
      <pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(after.design, null, 2)}</pre>
    </details>
  </section>;
}
