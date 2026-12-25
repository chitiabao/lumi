import { WorkspaceRoute } from '@/components/workbench/route';

export default async function DevicePage({ params }: PageProps<'/device/[id]'>) {
  const { id } = await params;
  return <WorkspaceRoute kind="device" id={id} />;
}
