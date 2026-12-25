import type { ChipConfig, DeviceResult, TemplateMeta } from '@/lib/contracts/generated';
import type { Report } from '@/features/chip/routing';

export type ChipGroup = {
  config: ChipConfig;
  report: Report & { passed: number; solver: string };
  failures: number;
  evidence: unknown;
};
export type Measurements = { chip: ChipGroup[]; xor: DeviceResult; templates: TemplateMeta[]; blank: ChipConfig };

export function initial(report: Pick<Report, 'matrices'>) {
  const index = report.matrices.findIndex(m => m.target.join() === '3,1,4,2' && m.wavelengthNm === 1550);
  return { index, input: 0, output: 2 };
}

export function selectMatrix(report: Pick<Report, 'matrices'>, target: number[], wavelength: number, input: number) {
  const index = report.matrices.findIndex(m => m.target.join() === target.join() && m.wavelengthNm === wavelength);
  return { index, input, output: target[input] - 1 };
}
