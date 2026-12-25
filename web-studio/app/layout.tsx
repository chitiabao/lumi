import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "lumi · 光子集成芯片设计与仿真",
  description: "面向光子集成芯片设计的 AI 辅助工作台。当前可设计多端口光子器件，优化波导几何与材料拓扑，按工况核验二维光场和输出功率。",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="zh-CN" data-theme="dark"><body>{children}</body></html>;
}
