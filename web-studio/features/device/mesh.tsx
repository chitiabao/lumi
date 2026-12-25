import { gridCells } from "@/lib/contracts/device";
import { constraints, type DeviceConfig, type EstimateResponse, type MeshOption, type MeshSize } from "@/lib/contracts/generated";

export type GridMode = MeshOption["preset"] | "custom";
export type GridEdit = { mode: GridMode; text: string };
const labels = { quick: "快速", standard: "标准", fine: "精细", verify: "验证", custom: "自定义" };
const { min, max } = constraints.DeviceConfig.gridNm;
export function parseGrid(text: string) {
  const value = Number(text);
  return /^\d+$/.test(text) && value >= min && value <= max ? value : null;
}

export function maskConflict(config: DeviceConfig) {
  const columns = gridCells(config.widthUm * 1000 / config.gridNm);
  const rows = gridCells(config.heightUm * 1000 / config.gridNm);
  const keys = (["initialMask", "topologyMask"] as const).filter(key => {
    const mask = config[key];
    return mask && (mask.columns !== columns || mask.rows !== rows);
  });
  if (!keys.length) return;
  const next = { ...config };
  const before = keys.map(key => {
    const mask = config[key]!;
    delete next[key];
    return `${key === "initialMask" ? "初始密度" : "拓扑区域"} ${mask.columns} × ${mask.rows}`;
  });
  return { next, message: `${before.join("、")} 与新网格 ${columns} × ${rows} 不匹配。` };
}

export function followGrid(grid: GridEdit, presets: MeshOption[]): GridEdit {
  const option = presets.find(p => p.preset === grid.mode);
  return option && option.gridNm !== Number(grid.text) ? { mode: grid.mode, text: String(option.gridNm) } : grid;
}

function dimensions(size: MeshSize) {
  return `${size.columns} × ${size.rows} 格 · ${size.widthNm} × ${size.heightNm} nm · 每波长 ${size.wavelengthCells.toFixed(1)} 格 · 宽度 ${size.widthCells.toFixed(1)} 格`;
}

export function MeshEditor({ grid, response, change }: {
  grid: GridEdit; response?: EstimateResponse; change: (next: GridEdit) => void;
}) {
  const options = response?.presets ?? [];
  const standard = options.find(p => p.preset === "standard");
  const chosen = options.find(p => p.preset === grid.mode);
  const value = parseGrid(grid.text);
  return <div className="space-y-1.5">
    <div className="grid grid-cols-[3fr_2fr] gap-2">
      <label className="grid min-w-0 gap-1">网格精度<select value={grid.mode} onChange={e => change(followGrid({ ...grid, mode: e.target.value as GridMode }, options))}>
        {constraints.MeshOption.preset.map((id,i) => <option key={id} value={id} disabled={!options[i]}>{labels[id]} · {options[i] ? `${options[i].gridNm} nm` : "待检测"}</option>)}
        <option value="custom">自定义</option>
      </select></label>
      <label className="grid min-w-0 gap-1">网格间距 (nm)<input inputMode="numeric" aria-invalid={value === null} value={grid.text} onChange={e => change({ mode: "custom", text: e.target.value })} /></label>
    </div>
    {value === null && <p className="text-destructive">请输入 {min}–{max} nm 的整数间距。</p>}
    {grid.mode === "custom" && standard && value && value > standard.targetNm && <p className="text-warning">比标准目标 {standard.targetNm} nm 粗，可能欠采样。</p>}
    {chosen && <p>主导因素 · {chosen.limiting.join("、")} {chosen.notes.join(" ")}</p>}
    {chosen?.error && <p className="text-destructive">{chosen.error}</p>}
    {response?.size && <p className="text-muted-foreground">设计区 {dimensions(response.size)}</p>}
    {!!options.length && <details><summary className="cursor-pointer text-accent-foreground">比较四档网格与限制因素</summary>
      {options.map(o => <div key={o.preset} className="mt-1 border-t pt-1">
        <strong>{labels[o.preset]} · {o.gridNm} nm</strong> · {o.limiting.join("、")}
        {o.size && <p>{dimensions(o.size)}</p>}
        {o.targetNm !== o.gridNm && <p>目标 {o.targetNm} nm，受 {min}–{max} nm 范围限制{o.targetNm < min && "，未达到目标"}</p>}
        {options.some(p => p !== o && p.gridNm === o.gridNm) && <p>受物理尺度和整数范围限制，与其他档位同值。</p>}
        {o.notes.join(" ")}{o.error && <p className="text-destructive">{o.error}</p>}
      </div>)}
      <p className="text-muted-foreground">验证档用于对比，不保证收敛。</p>
    </details>}
  </div>;
}
