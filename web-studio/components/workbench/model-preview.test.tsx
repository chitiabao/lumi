import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { drafts, featured, findDraft } from '@/features/templates/drafts';
import { chipConfig } from '@/lib/contracts/chip';
import { deviceSchema } from '@/lib/contracts/device';
import { move } from '@/features/schematic/net';
import { ModelPreview } from './model-preview';
import { FeaturedChip } from './featured-chip';

it('精选封装效果保留范例的输入和输出端口', () => {
  for (const { config } of featured) {
    const html = renderToStaticMarkup(<FeaturedChip config={config}/>);
    const ports = 'design' in config ? config.design.circuits.find(c => c.id === config.design.root)!.ports : config.ports;
    for (const port of ports) expect(html).toContain(`>${port.id}</text>`);
    expect(html).toContain('feGaussianBlur');
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
  }
});

it('首页范例和草稿按同一配置预览和载入，满足工作台契约', () => {
  for (const { id, config } of [...drafts, ...featured]) {
    expect(findDraft(`draft-${id}`)).toEqual(config);
    const schema = 'design' in config ? chipConfig : deviceSchema;
    const markup = renderToStaticMarkup(<ModelPreview config={schema.parse(config)}/>);
    expect(markup).toContain(config.name);
    expect(markup).not.toMatch(/NaN|Infinity|undefined/);
  }
  expect(findDraft('new')).toBeUndefined();
});

it('首页展示工作台原理图与器件画布，预览不包含工具栏或可聚焦控件', () => {
  for (const draft of drafts) {
    const config = structuredClone(draft.config);
    const before = renderToStaticMarkup(<ModelPreview config={config}/>);
    if ('design' in config) {
      const circuit = config.design.circuits.find(c => c.id === config.design.root)!;
      for (const node of circuit.instances) expect(before).toContain(`data-node="${node.id}"`);
      for (const port of circuit.ports) expect(before).toContain(`>${port.id}</text>`);
      const changed = move(config, circuit.instances[0].id, { x: 17, y: 21 });
      expect(renderToStaticMarkup(<ModelPreview config={changed}/>)).not.toEqual(before);
    } else {
      expect(before).toContain('<canvas');
      expect(before).not.toContain('<svg');
    }
    expect(before).not.toMatch(/<button|<a |tabindex="0"|<filter/i);
  }
});
