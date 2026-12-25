"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Maximize, Minus, Plus } from "lucide-react";
import type { DeviceConfig, DeviceStructure, FieldMatrix, Mask, OperatingCase } from "@/lib/contracts/generated";
import { gridCells as cells } from "@/lib/contracts/device";

type Props = {
  config: DeviceConfig;
  structure?: DeviceStructure;
  field?: FieldMatrix;
  operatingCase?: OperatingCase;
  onSection?: (section: "ports" | "guides") => void;
  preview?: boolean;
};
const modes = { structure: "结构", intensity: "场强", real: "实部" };
type Mode = keyof typeof modes;
const palettes = {
  structure: ["--field-zero", "--chart-1"],
  intensity: ["--intensity-zero", "--intensity-low", "--intensity-medium", "--intensity-high", "--intensity-max"],
  real: ["--field-negative", "--field-negative-mid", "--field-zero", "--field-positive-mid", "--field-positive"],
};
const fit = { zoom: 1, x: 0, y: 0 };

function raster({ columns, rows, values }: Mask, colors: string[], signed = false) {
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1 ||
      columns * rows !== values?.length || values.length > 4_000_000) return;
  const image = document.createElement("canvas");
  image.width = columns;
  image.height = rows;
  const ctx = image.getContext("2d");
  if (!ctx) return;
  const rgb = colors.map(color => parseInt(color.slice(1), 16));
  const pixels = ctx.createImageData(columns, rows);
  for (let i = 0; i < values.length; i++) {
    const v = signed ? (values[i] + 1) / 2 : values[i];
    if (!Number.isFinite(v)) return;
    const t = Math.min(1, Math.max(0, v)) * (rgb.length - 1);
    const a = Math.floor(t), b = Math.ceil(t);
    const offset = ((rows - 1 - Math.floor(i / columns)) * columns + i % columns) * 4;
    for (let k = 0; k < 3; k++) {
      const shift = 16 - k * 8;
      const start = (rgb[a] >> shift) & 255;
      pixels.data[offset + k] = start + (((rgb[b] >> shift) & 255) - start) * (t - a);
    }
    pixels.data[offset + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  return image;
}

function draft(config: DeviceConfig, columns: number, rows: number) {
  const { gridNm: grid, topologyMask } = config;
  const topology = config.mode === "topology" || config.mode === "joint";
  const free = topology && !topologyMask ? new Array<number>(columns * rows).fill(1) : undefined;
  const guides = (config.guides ?? []).flatMap(guide => {
    const start = config.ports.find(p => p.id === guide.start && p.side === "left");
    const end = config.ports.find(p => p.id === guide.end && p.side === "right");
    if (!start || !end || !Array.isArray(guide.points)) return [];
    const points = [{ ...start, xNm: 0 }, ...guide.points, { ...end, xNm: columns * grid }].map((p, i) => {
      const vars = config.variables?.filter(v => v.guide === guide.id && v.point === i - 1);
      const center = vars?.find(v => v.parameter === "centerNm");
      const half = (vars?.find(v => v.parameter === "widthNm")?.upper ?? p.widthNm) / 2;
      return { ...p, variable: !!vars?.length, low: (center?.lower ?? p.centerNm) - half, high: (center?.upper ?? p.centerNm) + half };
    });
    if (points.some((p, i) => ![p.xNm, p.centerNm, p.widthNm, p.low, p.high].every(Number.isFinite) ||
      p.widthNm <= 0 || (i > 0 && p.xNm - points[i - 1].xNm < grid))) return [];
    // 拓扑默认区域排除波导在全部允许取值下能覆盖的范围。
    if (free) for (let col = 0, i = 1; col < columns; col++) {
      const x = (col + 0.5) * grid;
      while (points[i].xNm < x) i++;
      const a = points[i - 1], b = points[i];
      const t = (x - a.xNm) / (b.xNm - a.xNm);
      const blend = t * t * (3 - 2 * t);
      const edge = col === 0 ? start : col === columns - 1 ? end : undefined;
      const bottom = edge ? Math.floor((edge.centerNm - edge.widthNm / 2) / grid) : Math.ceil((a.low + (b.low - a.low) * blend) / grid - 1.125);
      const top = edge ? Math.ceil((edge.centerNm + edge.widthNm / 2) / grid) : Math.floor((a.high + (b.high - a.high) * blend) / grid + 0.125) + 1;
      for (let row = Math.max(0, bottom); row < Math.min(rows, top); row++) free[row * columns + col] = 0;
    }
    return [points];
  });
  return { guides, area: free ? { columns, rows, values: free } : topology ? topologyMask : undefined };
}

export function DeviceCanvas({ config, structure, field, operatingCase, onSection, preview: thumbnail }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>("intensity");
  const [view, setView] = useState(fit);
  const active = field ? mode : "structure";
  const colors = palettes[active];
  const device = structure ?? config;
  const grid = device.gridNm;
  const columns = cells(device.widthUm * 1000 / grid), rows = cells(device.heightUm * 1000 / grid);
  const valid = grid >= 10 && grid <= 100 && columns >= 4 && rows >= 4 && columns <= 1200 && rows <= 1000 && Array.isArray(device.ports);
  const w = structure ? structure.widthUm * 1000 : columns * grid;
  const h = structure ? structure.heightUm * 1000 : rows * grid;
  const inputs = operatingCase ?? config.cases?.[0];
  const zoom = (factor: number) => setView(v => {
    const z = Math.min(8, Math.max(1, v.zoom * factor));
    return z === 1 ? fit : { zoom: z, x: v.x * z / v.zoom, y: v.y * z / v.zoom };
  });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const hits = useRef<{ path: Path2D; section: "ports" | "guides" }[]>([]);

  function hitAt(e: PointerEvent<HTMLCanvasElement>) {
    if (!onSection) return;
    const ctx = e.currentTarget.getContext("2d");
    const ratio = window.devicePixelRatio || 1;
    return hits.current.find(({ path }) => ctx?.isPointInPath(path, e.nativeEvent.offsetX * ratio, e.nativeEvent.offsetY * ratio));
  }
  const redraw = useRef<((view: typeof fit) => void) | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!valid || !canvas || !ctx) return;
    const style = getComputedStyle(canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const line = color("--canvas-line"), blue = color("--chart-1"), purple = color("--chart-2");
    const preview = structure || active !== "structure" ? undefined : draft(config, columns, rows);
    const mask = structure ? structure.mask : config.initialMask;
    const image = active !== "structure" && field ? raster({ ...field, values: field[active] }, colors.map(color), active === "real")
      : mask && mask.columns === columns && mask.rows === rows ? raster(mask, colors.map(color)) : undefined;
    const area = preview?.area;
    const region = area?.columns === columns && area.rows === rows ? raster(area, ["#000000", purple]) : undefined;
    const lead = Math.ceil(1280 / grid) * grid;
    const left = field ? field.xMinUm * 1000 : -lead;
    const right = field ? left + field.widthUm * 1000 : w + lead;
    const bottom = field ? field.yMinUm * 1000 : 0;
    const top = field ? bottom + field.heightUm * 1000 : h;

    function draw(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, view: typeof fit) {
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      // 缩略图按工作台尺寸等比缩放，端口标签与波导一起缩小。
      const ratio = thumbnail ? Math.min(1, canvas.clientWidth / 460, canvas.clientHeight / 190) : 1;
      const width = canvas.clientWidth / ratio, height = canvas.clientHeight / ratio;
      const dpr = (window.devicePixelRatio || 1) * (thumbnail ? Math.max(1, ratio * 2) : 1);
      if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
      if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      hits.current = [];
      const scale = Math.min(Math.max(1, width - 132) / (Math.max(w, right) - Math.min(0, left)),
        Math.max(1, height - 58) / (Math.max(h, top) - Math.min(0, bottom))) * view.zoom;
      const x = (nm: number) => width / 2 + view.x + (nm - (Math.min(0, left) + Math.max(w, right)) / 2) * scale;
      const y = (nm: number) => height / 2 + view.y - (nm - (Math.min(0, bottom) + Math.max(h, top)) / 2) * scale;
      ctx.font = `12px ${color("--studio-mono")}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      if ((!image && (structure || mask || active !== "structure")) || (area && !region) || !Number.isFinite(scale)) {
        ctx.fillStyle = color("--warning");
        ctx.fillText("请检查矩阵尺寸与网格设置", width / 2, height / 2);
        return;
      }
      if (preview && preview.guides.length !== (config.guides?.length ?? 0)) {
        ctx.fillStyle = color("--warning");
        ctx.fillText("部分波导无法预览，请检查端口和控制点", width / 2, 12);
      }
      ctx.fillStyle = color("--canvas-grid");
      for (let i = 12; i < width; i += 24) for (let j = 12; j < height; j += 24) ctx.fillRect(i, j, 1.4, 1.4);
      ctx.imageSmoothingEnabled = false;
      if (active === "structure") {
        ctx.fillStyle = color("--field-zero");
        ctx.fillRect(x(0), y(h), w * scale, h * scale);
        if (image) ctx.drawImage(image, x(0), y(h), w * scale, h * scale);
        if (region) {
          ctx.globalCompositeOperation = "screen";
          ctx.globalAlpha = 0.18;
          ctx.drawImage(region, x(0), y(h), w * scale, h * scale);
          ctx.globalCompositeOperation = "source-over";
          ctx.globalAlpha = 1;
        }
        if (preview) {
          const step = grid * Math.max(1, Math.ceil(7 / (grid * scale)));
          ctx.fillStyle = color("--canvas-line");
          ctx.globalAlpha = 0.16;
          for (let i = step; i < w; i += step) ctx.fillRect(x(i), y(h), 0.7, h * scale);
          for (let i = step; i < h; i += step) ctx.fillRect(x(0), y(i), w * scale, 0.7);
          ctx.globalAlpha = 1;
          for (const points of preview.guides) {
            const path = new Path2D();
            for (const sign of [1, -1]) {
              const side = sign === 1 ? points : [...points].reverse();
              const edge = (i: number) => y(side[i].centerNm + sign * side[i].widthNm / 2);
              path.lineTo(x(side[0].xNm), edge(0));
              for (let i = 1; i < side.length; i++) {
                const a = x(side[i - 1].xNm), b = x(side[i].xNm);
                path.bezierCurveTo(a + (b - a) / 3, edge(i - 1), b - (b - a) / 3, edge(i), b, edge(i));
              }
            }
            path.closePath();
            ctx.fillStyle = color("--wave-selected");
            ctx.fill(path);
            ctx.strokeStyle = blue;
            ctx.stroke(path);
            hits.current.push({ path, section: "guides" });
            for (const p of points.slice(1, -1)) {
              ctx.beginPath();
              ctx.arc(x(p.xNm), y(p.centerNm), p.variable ? 5 : 3, 0, Math.PI * 2);
              ctx.fillStyle = p.variable ? purple : line;
              ctx.fill();
              ctx.strokeStyle = color("--canvas");
              ctx.stroke();
            }
          }
        }
      } else if (image) ctx.drawImage(image, x(left), y(top), (right - left) * scale, (top - bottom) * scale);
      ctx.strokeStyle = line;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(x(0), y(h), w * scale, h * scale);
      ctx.setLineDash([]);
      for (const port of device.ports) {
        if (!Number.isFinite(port.centerNm) || !Number.isFinite(port.widthNm) || port.widthNm <= 0) continue;
        const input = inputs?.inputs?.some(i => i.port === port.id && i.amplitude > 0);
        const first = port.side === "left";
        const start = first ? x(Math.min(0, left)) : x(w), end = first ? x(0) : x(Math.max(w, right));
        const cy = y(port.centerNm), size = port.widthNm * scale;
        const path = new Path2D();
        path.rect(start, cy - size / 2, end - start, size);
        ctx.strokeStyle = input ? color("--success") : line;
        if (active === "structure") {
          ctx.fillStyle = color("--port-fill");
          ctx.fill(path);
        }
        ctx.stroke(path);
        const label = `${port.id}${input ? " →" : ""}`;
        const span = Math.min(58, ctx.measureText(label).width + 14);
        const cx = first ? start - 6 - span / 2 : end + 6 + span / 2;
        const tag = new Path2D();
        tag.roundRect(cx - span / 2, cy - 10, span, 20, 4);
        ctx.fillStyle = color("--panel");
        ctx.fill(tag);
        ctx.stroke(tag);
        ctx.fillStyle = input ? color("--success") : color("--heading");
        ctx.fillText(label, cx, cy, span - 8);
        path.addPath(tag);
        hits.current.unshift({ path, section: "ports" });
      }
    }
    let current = fit;
    redraw.current = view => {
      current = view;
      draw(canvas, ctx, current);
    };
    const observer = new ResizeObserver(() => draw(canvas, ctx, current));
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      redraw.current = null;
    };
  }, [active, colors, columns, config, device, field, grid, h, inputs, rows, structure, thumbnail, valid, w]);
  useEffect(() => { if (!thumbnail) redraw.current?.(view); });

  if (!valid) return <div className="grid size-full place-items-center bg-canvas text-muted-foreground">请检查设计区尺寸与网格间距</div>;
  if (thumbnail) return <canvas ref={ref} className="block size-full bg-canvas" aria-label="器件结构"/>;
  const button = "flex h-7 items-center justify-center rounded px-2 text-muted-foreground hover:bg-hover hover:text-heading disabled:opacity-40";
  return (
    <div className="flex size-full min-h-0 flex-col overflow-hidden bg-canvas p-3 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {field && <div className="flex rounded-md border bg-panel p-0.5">
          {(Object.keys(modes) as Mode[]).map(key => <button key={key} type="button" aria-pressed={key === active} className={`${button} aria-pressed:bg-accent aria-pressed:text-accent-foreground`} onClick={() => setMode(key)}>{modes[key]}</button>)}
        </div>}
        <div className="ml-auto flex items-center rounded-md border bg-panel p-0.5">
          <button type="button" className={button} aria-label="缩小" disabled={view.zoom <= 1} onClick={() => zoom(0.8)}><Minus size={14} /></button>
          <span className="w-11 text-center font-mono">{Math.round(view.zoom * 100)}%</span>
          <button type="button" className={button} aria-label="放大" disabled={view.zoom >= 8} onClick={() => zoom(1.25)}><Plus size={14} /></button>
          <button type="button" className={button} aria-label="复位视图" onClick={() => setView(fit)}><Maximize size={14} /></button>
        </div>
      </div>
      <canvas ref={ref} aria-label={`器件${modes[active]}，坐标原点位于设计区左下角`} className="min-h-0 w-full flex-1 touch-none"
        onPointerDown={e => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, moved: false };
        }}
        onPointerMove={e => {
          const d = drag.current;
          if (d && view.zoom > 1) {
            const dx = e.clientX - d.x, dy = e.clientY - d.y;
            if (d.moved || Math.hypot(dx, dy) > 3) {
              drag.current = { x: e.clientX, y: e.clientY, moved: true };
              setView(v => ({ ...v, x: v.x + dx, y: v.y + dy }));
            }
          }
          const hit = hitAt(e);
          e.currentTarget.style.cursor = d?.moved ? "grabbing" : hit ? "pointer" : view.zoom > 1 ? "grab" : "default";
        }}
        onPointerCancel={() => { drag.current = null; }}
        onPointerUp={e => {
          const hit = hitAt(e);
          if (hit && drag.current && !drag.current.moved) onSection?.(hit.section);
          drag.current = null;
        }} />
      <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
        <span>{w / 1000} × {h / 1000} μm · {grid} nm 网格</span>
        {structure || active !== "structure" ? <span className="flex items-center gap-2">
          {active === "structure" ? "材料密度" : active === "real" ? `Re(${field?.component ?? "E"}) / 峰值` : "|E|² / 峰值"}
          {active === "real" ? "−1" : "0"}<span className="h-1.5 w-24 rounded" style={{ background: `linear-gradient(to right, ${colors.map(c => `var(${c})`).join()})` }} />1
        </span> : <span className="flex gap-3">
          {inputs?.inputs?.some(i => i.amplitude > 0) && <span className="text-success">→ 激励</span>}
          {!!config.variables?.length && <span className="text-chart-2">● 可优化控制点</span>}
          {(config.mode === "joint" || config.mode === "topology") && <span className="text-chart-2">▧ 拓扑区</span>}
        </span>}
      </div>
    </div>
  );
}
