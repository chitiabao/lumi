import { WorkspaceRoute } from '@/components/workbench/route';

export default async function ChipPage({ params }: PageProps<'/chip/[id]'>) {
  const { id } = await params;
  return <WorkspaceRoute kind="chip" id={id} />;
}
