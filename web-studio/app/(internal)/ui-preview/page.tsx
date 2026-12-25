import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ComponentPreview } from "./component-preview";

const palette = [
  ["工作台", "bg-background text-foreground"],
  ["画布", "bg-canvas text-foreground"],
  ["面板", "bg-panel text-muted-foreground"],
  ["浮层", "bg-popover text-popover-foreground"],
  ["主操作", "bg-primary text-primary-foreground"],
  ["焦点", "bg-control text-ring"],
  ["选中", "bg-accent text-accent-foreground"],
  ["悬停", "bg-hover text-foreground"],
  ["禁用", "bg-control text-disabled"],
  ["错误", "bg-card text-destructive"],
  ["达标", "bg-card text-success"],
  ["未达标", "bg-card text-warning"],
  ["1310 nm", "bg-canvas text-chart-1"],
  ["1550 nm", "bg-canvas text-chart-2"],
];

export default function PreviewPage() {
  if (process.env.NODE_ENV !== "development") notFound();

  return (
    <main className="mx-auto grid max-w-4xl gap-6 p-8">
      <h1 className="text-xl font-semibold text-heading">石墨工作台开发预览</h1>
      <section aria-label="语义色板" className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {palette.map(([label, classes]) => (
          <div key={label} data-swatch={label} className={`rounded-md border border-border p-3 ${classes}`}>{label}</div>
        ))}
      </section>
      <section aria-label="字体与焦点" className="grid gap-3 border-t border-border pt-5">
        <h2 className="font-semibold text-heading">字体与焦点</h2>
        <p>设计区宽度 <span className="font-mono tabular-nums">4.00 μm</span></p>
        <p className="text-xs text-muted-foreground">参数与图例 12 px · 正文 13 px</p>
        <div className="flex gap-3">
          <Button>运行优化</Button>
          <Button variant="secondary">导出配置</Button>
          <Button disabled>通光测试</Button>
        </div>
      </section>
      <ComponentPreview />
    </main>
  );
}
