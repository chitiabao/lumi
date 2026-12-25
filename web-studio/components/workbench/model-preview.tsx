import type { Config } from '@/features/templates/catalog';
import type { DeviceStructure } from '@/lib/contracts/generated';
import { Schematic } from '@/features/schematic';
import { DeviceCanvas } from '@/features/device/canvas';
import s from './center.module.css';

export type PreviewData = { config: Config; structure?: DeviceStructure };

export function ModelPreview({ config, structure }: PreviewData) {
  const chip = 'design' in config;
  return <div className={s.engineeringPreview} role="img" aria-label={`${config.name} · ${chip ? '原理图' : '器件结构'}`}>
    <div inert className="size-full">
      {chip ? <Schematic config={config} selection="" onChange={() => {}} onSelect={() => {}}
        path={[]} powers={{}} editing={false} preview />
        : <DeviceCanvas config={config} structure={structure} operatingCase={config.cases[0]} preview />}
    </div>
  </div>;
}
