"use client";

import { useState } from "react";
import { ChevronDown, Download, LoaderCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

export function ComponentPreview() {
  const [command, setCommand] = useState("");
  return (
    <section aria-label="组件状态" className="grid gap-5 border-t border-border pt-5">
      <h2 className="font-semibold text-heading">组件状态</h2>
      <Breadcrumb><BreadcrumbList><BreadcrumbItem><BreadcrumbPage>工作台开发预览</BreadcrumbPage></BreadcrumbItem></BreadcrumbList></Breadcrumb>
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant="outline">设计草稿</Badge><Badge variant="success">已达标</Badge><Badge variant="warning">未达标</Badge>
        <Button disabled aria-busy="true"><LoaderCircle className="motion-safe:animate-spin" />正在优化</Button>
        <TooltipProvider><Tooltip><TooltipTrigger asChild><Button size="icon" variant="ghost" aria-label="导出配置示例"><Download /></Button></TooltipTrigger><TooltipContent>导出配置示例</TooltipContent></Tooltip></TooltipProvider>
      </div>
      <Progress value={48} aria-label="优化进度" />
      <div data-scroll-preview className="h-44 w-80 max-w-full overflow-auto rounded-md border border-border bg-panel p-3">
        <div className="grid min-h-48 content-end gap-3">
          <Field id="preview-width" label="器件有效设计区域的最大允许宽度" unit="μm" error="请输入 1 至 12 之间的数值" description="按微米填写">
            <Input id="preview-width" defaultValue="0" aria-invalid aria-describedby="preview-width-description preview-width-error" />
          </Field>
          <Field id="preview-material" label="材料平台"><Select defaultValue="soi"><SelectTrigger id="preview-material"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="soi">SOI</SelectItem><SelectItem value="sin">SiN</SelectItem></SelectContent></Select></Field>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="secondary" className="justify-between">版本操作<ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="start"><DropdownMenuItem onSelect={() => setCommand("已选择查看历史版本")}>查看历史版本</DropdownMenuItem><DropdownMenuItem onSelect={() => setCommand("已选择配置")}>查看配置</DropdownMenuItem><DropdownMenuItem disabled>真实预计算暂不可用</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <p role="status" className="text-muted-foreground">{command}</p>
      <Tabs defaultValue="results">
        <TabsList aria-label="预览面板"><TabsTrigger value="results">端口指标</TabsTrigger><TabsTrigger value="log">运行日志</TabsTrigger></TabsList>
        <TabsContent value="results" className="mt-3 w-64 max-w-full">
          <Table className="min-w-96"><TableHeader><TableRow><TableHead>波长与目标出口</TableHead><TableHead>目标透射率</TableHead><TableHead>当前透射率</TableHead></TableRow></TableHeader><TableBody><TableRow><TableCell>1310 nm → 端口 A</TableCell><TableCell>≥ 90%</TableCell><TableCell>92.4%</TableCell></TableRow></TableBody></Table>
        </TabsContent>
        <TabsContent value="log" className="mt-3">第 120 次迭代完成。</TabsContent>
      </Tabs>
    </section>
  );
}
