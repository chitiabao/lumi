import type { ComponentPropsWithRef } from 'react';
import type { ZodType } from 'zod';
import type { ChipConfig } from '@/lib/contracts/generated';
import type { Measurements } from './data';

export const data: Measurements = JSON.parse(document.getElementById('measurements')!.textContent!);
export const guide = () => { window.dispatchEvent(new Event('lumi:guide')); };
export const chip = '/chip/draft-benes';
export const device = '/device/draft-xor';
export function navigate(url: string) {
  const dest = url.split('?')[0];
  if (dest !== '/' && dest !== chip && dest !== device) return guide();
  if (new URLSearchParams(location.search).has('help')) {
    const url = new URL(location.href);
    url.searchParams.delete('help');
    url.hash = dest;
    location.assign(url);
    return;
  }
  location.hash = dest;
}
const router = { push: navigate, replace: navigate };
export const useRouter = () => router;
export const useSearchParams = () => new URLSearchParams();
export default function Link({href = '/', ...props}: ComponentPropsWithRef<'a'>) {
  const sample = href === chip || href === device;
  return <a {...props} href={sample || href === '/' ? `#${href}` : '#guide'} data-sample={sample || undefined}
    onClick={e => {e.preventDefault(); navigate(href);}}/>;
}
export function useWizard() {
  return { wizard: null, show: (id: string) => id === 'benes' ? navigate(chip) : id === 'xor' ? navigate(device) : guide() };
}

export class ApiError extends Error {}
export const taskPath = (id: string) => `/api/tasks/${id}`;
export const getHealth = async () => { throw new ApiError('预计算回放无需连接计算服务'); };
export async function request<T>(path: string, schema: ZodType<T>, signal: AbortSignal, post?: ChipConfig): Promise<T> {
  signal.throwIfAborted();
  if (path === '/api/templates') return schema.parse(data.templates);
  if (path === '/api/chips/templates/blank') return schema.parse(data.blank);
  if (path === '/api/chips/evidence') {
    const group = data.chip.find(g => g.config.design === post?.design);
    if (group) return schema.parse(group.evidence);
  }
  if (!post && ['/api/chips/projects','/api/devices/projects','/api/chips/models'].includes(path)) return schema.parse([]);
  guide();
  throw new ApiError('此操作需要完整版。');
}
