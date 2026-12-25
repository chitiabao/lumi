"use client";

import { useState } from "react";

const num = (value: number, digits = 2) => {
  if (!Number.isFinite(value)) return "−∞";
  return value.toFixed(digits);
};
const percent = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;

export function HelpVisual({ name }: { name: string }) {
  switch (name) {
    case "workflow-map": return <WorkflowMap />;
    case "mzi-phase": return <MziPhase />;
    case "power-matrix-demo": return <PowerMatrixDemo />;
    case "switch-controls": return <SwitchControls />;
    case "grid-explorer": return <GridExplorer />;
    case "objective-demo": return <ObjectiveDemo />;
    case "revision-timeline": return <RevisionTimeline />;
    case "baseline-flow": return <BaselineFlow />;
    case "model-pipeline": return <ModelPipeline />;
    case "evidence-strip": return <EvidenceStrip />;
    case "signoff-layers": return <SignoffLayers />;
    case "task-flow": return <TaskFlow />;
    case "ai-modes": return <AiModes />;
    case "port-channels": return <PortChannels />;
    case "optimization-modes": return <OptimizationModes />;
    case "calibration-limits": return <CalibrationLimits />;
    case "test-modes": return <TestModes />;
    case "sweep-explorer": return <SweepExplorer />;
    default: return <p className="hv-missing">该演示暂不可用。</p>;
  }
}

function Step({ index, title, text }: { index: string; title: string; text: string }) {
  return <div className="hv-step"><b>{index}</b><strong>{title}</strong><span>{text}</span></div>;
}

function WorkflowMap() {
  return <div className="hv-card hv-workflow">
    <div className="hv-card-head"><strong>两条起点，一条闭环</strong><span>芯片、器件与模型库怎样连接</span></div>
    <div className="hv-lane hv-lane-chip">
      <span className="hv-lane-name">芯片路线</span>
      <Step index="1" title="选范例或模板" text="工程中心 → 新建 / 示例" />
      <i>→</i>
      <Step index="2" title="连线与测试" text="实例 · 端口 · 目标排列" />
      <i>→</i>
      <Step index="3" title="运行仿真" text="当前排列 / 全部排列 / 扫频" />
      <i>→</i>
      <Step index="4" title="读结果" text="功率矩阵 · 最差插损 / 串扰" />
    </div>
    <div className="hv-lane hv-lane-device">
      <span className="hv-lane-name">器件路线</span>
      <Step index="1" title="设置器件" text="材料 · 网格 · 端口 · 工况" />
      <i>→</i>
      <Step index="2" title="求解或优化" text="正向 / 拓扑 / 几何 / 联合" />
      <i>→</i>
      <Step index="3" title="提取模型" text="映射 · 采样 · 校准" />
      <i>→</i>
      <Step index="4" title="发布到模型库" text="用此模型新建芯片 / 放置 / 替换" />
    </div>
    <div className="hv-loop">
      <span>闭环复测</span>
      <b>固定基线</b><i>→</i><b>预览替换模型</b><i>→</i>
      <b>固定复测 / 重新选路</b><i>→</i><b>对照报告</b><i>→</i><b>回到来源器件继续改</b>
    </div>
  </div>;
}

function MziPhase() {
  const [deg, setDeg] = useState(0);
  const rad = deg * Math.PI / 180;
  const out1 = (1 - Math.cos(rad)) / 2;
  const out2 = (1 + Math.cos(rad)) / 2;
  const presets = [0, 90, 180, 270, 360];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>干涉演示：转动移相器，看功率去哪</strong><span>单输入 IN1 = 1，两个 50/50 耦合器，无损</span></div>
    <svg className="hv-mzi-svg" viewBox="0 0 560 150" role="img" aria-label="MZI 双臂干涉示意图">
      <path d="M20 75 H85" className="hv-wire" />
      <circle cx="85" cy="75" r="7" className="hv-node" />
      <path d="M85 75 C120 75 120 40 165 40 H390 C430 40 430 75 460 75" className="hv-wire hv-wire-hot" />
      <path d="M85 75 C120 75 120 110 165 110 H390 C430 110 430 75 460 75" className="hv-wire" />
      <circle cx="270" cy="40" r="20" className="hv-phase-ring" />
      <text x="270" y="45" textAnchor="middle" className="hv-svg-text">{deg}°</text>
      <text x="28" y="68" className="hv-svg-label">IN1</text>
      <text x="470" y="62" className="hv-svg-label">OUT1</text>
      <text x="470" y="94" className="hv-svg-label">OUT2</text>
      <path d="M460 75 C478 75 478 55 510 55" className="hv-wire hv-wire-hot" />
      <path d="M460 75 C478 75 478 95 510 95" className="hv-wire" />
      <text x="200" y="30" className="hv-svg-sub">移相臂 φ</text>
    </svg>
    <div className="hv-bars">
      <div><span>OUT1</span><div className="hv-bar"><i style={{ width: `${out1 * 100}%` }} /></div><b>{percent(out1)}</b></div>
      <div><span>OUT2</span><div className="hv-bar"><i style={{ width: `${out2 * 100}%` }} /></div><b>{percent(out2)}</b></div>
    </div>
    <label className="hv-range"><span>移相器相位 φ</span><input type="range" min={0} max={360} step={1} value={deg} onChange={event => setDeg(Number(event.target.value))} /><b>{deg}° / {rad.toFixed(2)} rad</b></label>
    <div className="hv-presets">{presets.map(value =>
      <button type="button" key={value} aria-pressed={deg === value} onClick={() => setDeg(value)}>{value}°</button>)}</div>
    <p className="hv-live" aria-live="polite">
      输出功率：OUT1 = {percent(out1)}，OUT2 = {percent(out2)}。0° 时几乎全从 OUT2 出；90° 时各分一半；180° 时几乎全从 OUT1 出。总输出保持 100%。
    </p>
  </div>;
}

const matrixRows = [
  { input: "IN1", target: 2, values: [0.002, 0.008, 0.80, 0.001] },
  { input: "IN2", target: 0, values: [0.80, 0.005, 0.001, 0.008] },
  { input: "IN3", target: 3, values: [0.003, 0.001, 0.010, 0.79] },
  { input: "IN4", target: 1, values: [0.004, 0.78, 0.002, 0.003] },
];

function PowerMatrixDemo() {
  const [rowIndex, setRowIndex] = useState(0);
  const [target, setTarget] = useState(2);
  const row = matrixRows[rowIndex];
  const values = row.values;
  const targetPower = values[target];
  const leakIndex = values.reduce((best, value, index) => index !== target && value > values[best] ? index : best, values.findIndex((_, index) => index !== target));
  const maxLeak = values[leakIndex] ?? 0;
  const il = targetPower > 0 ? -10 * Math.log10(targetPower) : null;
  const xt = targetPower > 0 ? (maxLeak > 0 ? 10 * Math.log10(maxLeak / targetPower) : -Infinity) : null;
  const passIl = il !== null && il <= 3;
  const passXt = xt !== null && xt <= -20;
  const total = values.reduce((sum, value) => sum + value, 0);
  function selectRow(index: number) {
    setRowIndex(index);
    setTarget(matrixRows[index].target);
  }
  return <div className="hv-card">
    <div className="hv-card-head"><strong>功率矩阵计算器</strong><span>示例数据 · 点击行或列查看插损与串扰</span></div>
    <div className="hv-matrix-wrap">
      <table className="hv-matrix">
        <thead><tr><th>输入 \ 输出</th>{["OUT1", "OUT2", "OUT3", "OUT4"].map((label, index) =>
          <th key={label}><button type="button" aria-pressed={target === index} onClick={() => setTarget(index)}>{label}</button></th>)}</tr></thead>
        <tbody>{matrixRows.map((item, r) =>
          <tr key={item.input} data-active={r === rowIndex}>
            <th><button type="button" aria-pressed={r === rowIndex} onClick={() => selectRow(r)}>{item.input}</button></th>
            {item.values.map((value, c) =>
              <td key={c} data-target={c === target} data-leak={r === rowIndex && c === leakIndex}
                style={{ background: `rgba(115, 186, 255, ${Math.min(0.72, value * 0.85)})` }}
                onClick={() => { setRowIndex(r); setTarget(c); }}>
                {value.toFixed(3)}
              </td>)}</tr>)}</tbody>
      </table>
    </div>
    <div className="hv-metrics">
      <div className="hv-metric"><span>目标功率 / 入射功率</span><b>{row.input} → OUT{target + 1}　{targetPower.toFixed(3)}</b></div>
      <div className="hv-metric"><span>插损 IL = −10 log₁₀(目标 ÷ 入射)</span><b>{il === null ? "目标零功率" : `${num(il)} dB`}</b><em data-pass={passIl}>{il === null ? "失败" : passIl ? "达标（≤ 3 dB）" : "未达标"}</em></div>
      <div className="hv-metric"><span>最大泄漏 OUT{leakIndex + 1} = {maxLeak.toFixed(3)}</span><b>{xt === null ? "不适用" : `串扰 XT = ${num(xt)} dB`}</b><em data-pass={passXt}>{xt === null ? "目标为零" : passXt ? "达标（≤ −20 dB）" : "未达标"}</em></div>
      <div className="hv-metric"><span>该行总输出</span><b>{percent(total)}</b><em>其余 {(1 - total).toFixed(3)} 为损耗或未计入项</em></div>
    </div>
    <p className="hv-live">串扰只取最大的单个非目标出口，不把多个泄漏格相加。临界值以原始数值判定，界面显示会舍入。</p>
  </div>;
}

function SwitchControls() {
  const [bits, setBits] = useState([0, 1, 1, 0, 1, 0]);
  function toggle(index: number) {
    setBits(list => list.map((bit, i) => i === index ? (bit ? 0 : 1) : bit));
  }
  return <div className="hv-card">
    <div className="hv-card-head"><strong>六位控制字演示</strong><span>0 = 直通（相位 π）　1 = 交叉（相位 0）</span></div>
    <div className="hv-word" aria-live="polite"><span>当前示例控制字</span><code>{bits.join("")}</code></div>
    <div className="hv-switches">{bits.map((bit, index) =>
      <button type="button" key={index} className="hv-switch" aria-pressed={bit === 1} onClick={() => toggle(index)}>
        <span>开关 {index + 1} · {bit}</span>
        <svg viewBox="0 0 64 48" aria-hidden="true">
          {bit === 0 ? <>
            <path d="M10 14 H54" className="hv-wire hv-wire-hot" />
            <path d="M10 34 H54" className="hv-wire" />
          </> : <>
            <path d="M10 14 C26 14 38 34 54 34" className="hv-wire hv-wire-hot" />
            <path d="M10 34 C26 34 38 14 54 14" className="hv-wire" />
          </>}
          <circle cx="10" cy="14" r="4" className="hv-node" /><circle cx="10" cy="34" r="4" className="hv-node" />
          <circle cx="54" cy="14" r="4" className="hv-node" /><circle cx="54" cy="34" r="4" className="hv-node" />
        </svg>
        <em>{bit ? "交叉" : "直通"}</em>
      </button>)}</div>
    <div className="hv-presets">
      <button type="button" onClick={() => setBits([0, 0, 0, 0, 0, 0])}>全直通 000000</button>
      <button type="button" onClick={() => setBits([0, 1, 1, 0, 1, 0])}>示例 011010</button>
      <button type="button" onClick={() => setBits([1, 1, 1, 1, 1, 1])}>全交叉 111111</button>
    </div>
    <p className="hv-live">本演示展示单个 2×2 开关的“直通/交叉”约定。实际 4×4 网络有 6 个开关，不同控制字可能得到同一排列；自动选路会按串扰、插损和控制字顺序挑选。</p>
  </div>;
}

function GridExplorer() {
  const [spacing, setSpacing] = useState(50);
  const [size, setSize] = useState(0);
  const sizes = [{ w: 3, h: 3 }, { w: 4, h: 3 }, { w: 4, h: 4 }];
  const { w, h } = sizes[size];
  const cols = w * 1000 / spacing;
  const rows = h * 1000 / spacing;
  const cells = cols * rows;
  const relative = Math.pow(80 / spacing, 2);
  const viewW = 320;
  const viewH = viewW * h / w;
  const options = [20, 40, 50, 60, 80, 100];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>网格密度换算器</strong><span>示例设计区 · 间距越小，格数越多</span></div>
    <div className="hv-grid-layout">
      <svg className="hv-grid-svg" viewBox={`0 0 ${viewW} ${viewH}`} role="img" aria-label={`${w} 乘 ${h} 微米网格示意图`}>
        <rect x="0" y="0" width={viewW} height={viewH} className="hv-grid-bg" />
        {Array.from({ length: cols + 1 }, (_, i) => <line key={`v${i}`} x1={i / cols * viewW} x2={i / cols * viewW} y1="0" y2={viewH} className="hv-grid-line" />)}
        {Array.from({ length: rows + 1 }, (_, i) => <line key={`h${i}`} x1="0" x2={viewW} y1={i / rows * viewH} y2={i / rows * viewH} className="hv-grid-line" />)}
        <path d={`M0 ${viewH * 0.62} C ${viewW * 0.3} ${viewH * 0.62} ${viewW * 0.35} ${viewH * 0.38} ${viewW * 0.62} ${viewH * 0.38} H ${viewW}`} className="hv-wave" />
      </svg>
      <div className="hv-grid-stats">
        <div><span>区域尺寸</span><b>{w} × {h} μm</b></div>
        <div><span>网格间距</span><b>{spacing} nm</b></div>
        <div><span>列 × 行</span><b>{cols} × {rows}</b></div>
        <div><span>设计区格数</span><b>{cells.toLocaleString()} 格</b></div>
        <div className="hv-meter"><span>相对 80 nm 网格工作量</span><b>{relative.toFixed(2)}×</b><i style={{ width: `${Math.min(100, relative / 16 * 100)}%` }} /></div>
        <p>完整网格还会包含设计区外的引线和边界，预检里的格数与峰值内存通常更大。</p>
      </div>
    </div>
    <div className="hv-presets">
      {options.map(nm => <button type="button" key={nm} aria-pressed={spacing === nm} onClick={() => setSpacing(nm)}>{nm} nm</button>)}
    </div>
    <div className="hv-presets">
      {sizes.map((item, index) => <button type="button" key={index} aria-pressed={size === index} onClick={() => setSize(index)}>{item.w} × {item.h} μm</button>)}
    </div>
    <p className="hv-live">间距减半，格数约变为 4 倍。是否足够细要比较同一结构在更细网格下的结果，不能只看档位名称。</p>
  </div>;
}

function ObjectiveDemo() {
  const [p1, setP1] = useState(0.30);
  const [p2, setP2] = useState(0.30);
  const [requirePower, setRequirePower] = useState(true);
  const total = p1 + p2;
  const ratio = total > 0 ? p1 / total : 0;
  const ratioPass = Math.abs(ratio - 0.5) <= 0.02;
  const powerPass = total >= 0.8;
  const overall = ratioPass && (!requirePower || powerPass);
  return <div className="hv-card">
    <div className="hv-card-head"><strong>目标验收演示：比例对了，总功率不一定够</strong><span>分光比例 50/50 ± 0.02；总功率下限 0.8</span></div>
    <div className="hv-obj-bars">
      <div><span>OUT1 功率</span><div className="hv-bar"><i style={{ width: `${p1 * 100}%` }} /></div><b>{p1.toFixed(2)}</b></div>
      <div><span>OUT2 功率</span><div className="hv-bar"><i style={{ width: `${p2 * 100}%` }} /></div><b>{p2.toFixed(2)}</b></div>
    </div>
    <div className="hv-sliders">
      <label>OUT1 <input type="range" min={0} max={1} step={0.01} value={p1} onChange={event => setP1(Number(event.target.value))} /></label>
      <label>OUT2 <input type="range" min={0} max={1} step={0.01} value={p2} onChange={event => setP2(Number(event.target.value))} /></label>
      <label className="hv-check"><input type="checkbox" checked={requirePower} onChange={event => setRequirePower(event.target.checked)} /> 同时要求总功率 ≥ 0.8</label>
    </div>
    <div className="hv-verdict" data-pass={overall}>
      <span>当前结果</span>
      <b>{overall ? "通过全部目标" : "未通过"}</b>
      <em>分光比例 {percent(ratio, 0)}：{ratioPass ? "达标" : "未达标"}</em>
      <em>总功率 {total.toFixed(2)}：{requirePower ? (powerPass ? "达标" : "未达标") : "未启用下限"}</em>
    </div>
    <p className="hv-live">把两路各设成 0.30：比例仍是 50/50，但总功率只有 0.60。只设比例目标会误判，因此分光器通常要同时设置“功率下限”。</p>
  </div>;
}

const revisions = [
  { label: "D1 · r1", title: "初始保存", detail: "建立工程并保存：中心波长 1550 nm，普通激励。" },
  { label: "D1 · r2", title: "只改测试条件", detail: "把中心波长改到 1560 nm 再保存：设计没变，D 仍为 1，修订递增到 r2。" },
  { label: "D2 · r3", title: "改设计本身", detail: "改连接或器件参数并保存：设计发生实质变化，D 升到 2，修订继续到 r3。" },
  { label: "D2 · r4", title: "恢复旧修订", detail: "恢复 r1 会把旧配置写成新的 r4，旧记录 r1～r3 仍然保留，不会删除历史。" },
];

function RevisionTimeline() {
  const [active, setActive] = useState(3);
  return <div className="hv-card">
    <div className="hv-card-head"><strong>D 与 r 怎么变化</strong><span>点击节点查看每一步发生了什么</span></div>
    <div className="hv-timeline">{revisions.map((item, index) =>
      <button type="button" key={item.label} data-active={index === active} onClick={() => setActive(index)}>
        <i>{index + 1}</i><b>{item.label}</b><span>{item.title}</span>
      </button>)}</div>
    <div className="hv-timeline-detail"><b>{revisions[active].label}</b><p>{revisions[active].detail}</p></div>
    <p className="hv-live">D（设计版本）看“结构有没有实质变化”；r（修订号）每保存一次就加 1。对照结果时两个都要记。</p>
  </div>;
}

function BaselineFlow() {
  return <div className="hv-card">
    <div className="hv-card-head"><strong>固定复测 vs 重新选路</strong><span>同一个基线出发，两种实验分别回答不同问题</span></div>
    <div className="hv-base"><span>基线（标准考卷）</span><b>一次普通运行 · 固定修订 / 运行号</b><em>控制表 · 输入与相位 · 波长 · 验收规则</em></div>
    <div className="hv-branches">
      <div className="hv-branch">
        <span>分支 1</span><strong>固定复测</strong>
        <p>沿用基线实际生效的控制表（含手动控制值），只替换模型。</p>
        <em>回答：原控制策略下，新器件让整片变好还是变差？</em>
      </div>
      <div className="hv-branch hv-branch-warn">
        <span>分支 2</span><strong>重新选路</strong>
        <p>清除固定表和手动字，允许系统重新选择控制字；仅排列类实验可用。</p>
        <em>回答：换一套控制状态，能否恢复或进一步改善？</em>
      </div>
    </div>
    <div className="hv-report"><span>对照报告</span><b>基线 vs 复测</b><em>达标排列 · 失败路数 · 最差插损 / 串扰 · 逐路分类与定位</em></div>
    <p className="hv-live">两类实验分别保存、都实时求解，不会改写普通运行设置。重新选路包含控制策略变化的影响，不能全部归因于模型。</p>
  </div>;
}

function ModelPipeline() {
  return <div className="hv-card">
    <div className="hv-card-head"><strong>模型的一生</strong><span>从器件结果到芯片，再回到器件</span></div>
    <div className="hv-pipeline">
      <Step index="1" title="器件求解并保存" text="结构版本与任务一致" />
      <i>→</i>
      <Step index="2" title="提取预检" text="单模 TE0 · 端口映射 · 采样点" />
      <i>→</i>
      <Step index="3" title="提取与校准" text="连续 / 固化结构 · 误差阈值" />
      <i>→</i>
      <Step index="4" title="发布版本" text="库 ID + 版本；已有芯片不自动漂移" />
      <i>→</i>
      <Step index="5" title="新建 / 放置 / 替换" text="保存芯片后预览影响路径" />
      <i>→</i>
      <Step index="6" title="固定基线复测" text="回到来源器件可继续迭代 v2" />
    </div>
    <p className="hv-live">提取模型只在采样波长有效；芯片中心波长和每个扫频点都要有样本。发布新版本不会自动改变已保存芯片的模型快照。</p>
  </div>;
}

function EvidenceStrip() {
  const points = [
    { nm: "1540 nm", state: "过期", text: "旧版本记录", tone: "warn" },
    { nm: "1550 nm", state: "已覆盖", text: "当前版本 · 同工况", tone: "ok" },
    { nm: "1560 nm", state: "缺失", text: "仅有待测计划", tone: "miss" },
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>外部证据覆盖示意</strong><span>请求波长 1540 / 1550 / 1560 nm</span></div>
    <div className="hv-strip">{points.map(point =>
      <div key={point.nm} className="hv-point" data-tone={point.tone}>
        <b>{point.nm}</b><strong>{point.state}</strong><span>{point.text}</span>
      </div>)}</div>
    <div className="hv-strip-summary">
      <span>覆盖 1 / 3</span><span>缺失 1</span><span>过期 1</span><span>本次范围外 0</span>
    </div>
    <p className="hv-live">只有版本、工况和波长都对得上才算覆盖。覆盖不等于数据真实或合格，也不能代替制造签核。</p>
  </div>;
}

function SignoffLayers() {
  const layers = [
    { name: "教学工况计算", badge: "可在此操作", tone: "ok", text: "V²/R 算功耗、热阻矩阵算温升；结果独立展示，不计入外部证据。" },
    { name: "版图回标", badge: "引擎提供", tone: "warn", text: "布局布线、规则检查、连接核对与回标由引擎/后端提供；工作台提供验证证据面板。" },
    { name: "制造签核", badge: "当前不提供", tone: "miss", text: "需要真实工艺库、器件几何、适用规则与独立验证证据。" },
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>三层“验证”能证明什么</strong><span>结论不能互相替代</span></div>
    <div className="hv-layers">{layers.map(layer =>
      <div key={layer.name} className="hv-layer" data-tone={layer.tone}>
        <b>{layer.name}</b><strong>{layer.badge}</strong><span>{layer.text}</span>
      </div>)}</div>
    <p className="hv-live">规则检查通过不等于光学指标达标；采样覆盖完整不等于可制造。</p>
  </div>;
}

function TaskFlow() {
  return <div className="hv-card">
    <div className="hv-card-head"><strong>一次计算任务的旅程</strong><span>从预检到结果，以及两条支路</span></div>
    <div className="hv-pipeline">
      <Step index="1" title="预检" text="配置 · 网格 · 激励 · 资源" />
      <i>→</i>
      <Step index="2" title="保存修订" text="记录当前配置快照" />
      <i>→</i>
      <Step index="3" title="提交任务" text="排队 → 计算 / 优化" />
      <i>→</i>
      <Step index="4" title="读取结果" text="结果与修订、任务号绑定" />
      <i>→</i>
      <Step index="5" title="保存成功" text="状态栏确认已完成" />
    </div>
    <div className="hv-branches">
      <div className="hv-branch hv-branch-warn"><span>支路 A</span><strong>取消 / 断线</strong><p>取消只在求解步骤之间生效；断线后先查询原任务，再决定重连或重试。</p></div>
      <div className="hv-branch hv-branch-warn"><span>支路 B</span><strong>失败 / 中断</strong><p>先读日志中的迭代与错误原因，修正参数或恢复服务后重试；不要连续重复提交。</p></div>
    </div>
    <p className="hv-live">结果标题中的修订、来源和运行号是判断“这套数字属于哪次运行”的依据。</p>
  </div>;
}

function AiModes() {
  const rows = [
    ["读取工程与结果", "可", "可", "可"],
    ["修改草稿 / 参数", "不可", "审阅确认", "直接执行"],
    ["运行 / 取消计算", "不可", "审阅确认", "直接执行"],
    ["适合场景", "先讨论方案", "默认推荐", "已保存副本并确认预算"],
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>三种助手模式能做什么</strong><span>模式菜单在输入框下方</span></div>
    <div className="hv-table-wrap"><table className="hv-table">
      <thead><tr><th>能力</th><th>计划模式</th><th>确认执行</th><th>自动执行</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row[0]}>{row.map((cell, i) => i === 0 ? <th key={i}>{cell}</th> : <td key={i} data-kind={cell}>{cell}</td>)}</tr>)}</tbody>
    </table></div>
    <p className="hv-live">自动执行会直接修改、计算或取消任务。启用前先保存副本并确认资源预算；不确定时用确认执行逐项审阅。</p>
  </div>;
}

function PortChannels() {
  const [te1In1, setTe1In1] = useState(false);
  const [te1Out1, setTe1Out1] = useState(false);
  const channels = [
    "IN1 · TE0", ...(te1In1 ? ["IN1 · TE1"] : []), "IN2 · TE0",
    "OUT1 · TE0", ...(te1Out1 ? ["OUT1 · TE1"] : []), "OUT2 · TE0",
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>端口、模式与通道</strong><span>端口 + 模式 = 一条可单独激励的通道</span></div>
    <svg className="hv-port-svg" viewBox="0 0 560 170" role="img" aria-label="器件端口与模式示意图">
      <rect x="150" y="30" width="260" height="110" rx="12" className="hv-device-box" />
      <text x="280" y="90" textAnchor="middle" className="hv-svg-sub">器件设计区</text>
      <path d="M20 60 H150" className="hv-wire hv-wire-hot" /><path d="M20 112 H150" className="hv-wire" />
      <path d="M410 60 H540" className="hv-wire" /><path d="M410 112 H540" className="hv-wire hv-wire-hot" />
      <text x="28" y="52" className="hv-svg-label">IN1</text><text x="28" y="104" className="hv-svg-label">IN2</text>
      <text x="472" y="52" className="hv-svg-label">OUT1</text><text x="472" y="104" className="hv-svg-label">OUT2</text>
      {te1In1 && <path d="M20 82 H150" className="hv-wire hv-wire-amber" />}
      {te1Out1 && <path d="M410 82 H540" className="hv-wire hv-wire-amber" />}
    </svg>
    <div className="hv-presets">
      <button type="button" aria-pressed={te1In1} onClick={() => setTe1In1(!te1In1)}>IN1 启用 TE1</button>
      <button type="button" aria-pressed={te1Out1} onClick={() => setTe1Out1(!te1Out1)}>OUT1 启用 TE1</button>
    </div>
    <div className="hv-channel-list">{channels.map(item => <span key={item}>{item}</span>)}</div>
    <p className="hv-live">独立器件实验可使用 TE0 / TE1；准备提取芯片模型时，每个端口只保留 TE0 单模。工况按通道指定振幅和相位。</p>
  </div>;
}

function OptimizationModes() {
  const modes = [
    { name: "正向仿真", change: "不优化，只算当前结构", use: "验证端口、透射、场分布；作为后续优化基线", extra: "迭代 0 · 无变量" },
    { name: "拓扑优化", change: "设计区材料密度 0–1", use: "形状未知，需要探索材料分布", extra: "需要拓扑区、初始密度、至少一个目标" },
    { name: "几何优化", change: "波导控制点宽度 / 中心", use: "波导形状已定，只微调参数", extra: "需要波导变量与上下界、至少一个目标" },
    { name: "联合优化", change: "几何变量 + 材料密度", use: "同时需要调形状和拓扑自由度", extra: "先排好波导边界，避免变量区间重叠" },
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>四种求解模式对照</strong><span>先问“我要改什么”，再选模式</span></div>
    <div className="hv-mode-grid">{modes.map(mode =>
      <div key={mode.name} className="hv-mode-card"><strong>{mode.name}</strong><span>{mode.change}</span><p>{mode.use}</p><em>{mode.extra}</em></div>)}</div>
  </div>;
}

function CalibrationLimits() {
  const limits = [
    ["复振幅误差", "≤ 10⁻⁶", "模型与局部求解的复振幅差"],
    ["功率误差", "≤ 10⁻⁶", "模型与局部求解的功率差"],
    ["入射误差", "≤ 0.01", "入射场拟合误差"],
    ["反射功率比", "≤ 1%", "最坏反射功率占比"],
    ["最大奇异值", "≤ 1 + 10⁻⁹", "无源 / 能量检查"],
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>校准阈值速览</strong><span>校准通过 = 模型复现局部仿真的程度</span></div>
    <div className="hv-limit-grid">{limits.map(item =>
      <div key={item[0]} className="hv-limit"><span>{item[0]}</span><b>{item[1]}</b><em>{item[2]}</em></div>)}</div>
    <p className="hv-live">校准通过不等于器件光学指标达标。即使通过，也要检查固化结构的传输功率与你关心的比例 / 总透过率目标。</p>
  </div>;
}

function TestModes() {
  const modes = [
    { name: "相干激励", count: "1 个条件", detail: "指定输入复振幅与相位，观察单次干涉输出；用于相位、合束、MZI 教学。" },
    { name: "当前排列", count: "4 条记录 / 排列", detail: "为当前目标排列自动或手动选控制字，逐个激励输入，核对目标出口。" },
    { name: "全部排列", count: "24 × 4 = 96 条", detail: "中心波长下测试可达排列，核对拓扑覆盖与实际输出，不重新选路。" },
    { name: "全排列扫频", count: "24 × 4 × N 条", detail: "固定每个排列在中心波长选出的控制字，逐波长扫描带宽表现。" },
  ];
  return <div className="hv-card">
    <div className="hv-card-head"><strong>四种测试集分别测什么</strong><span>按问题选模式，别用错口径</span></div>
    <div className="hv-mode-grid">{modes.map(mode =>
      <div key={mode.name} className="hv-mode-card"><strong>{mode.name}</strong><span>{mode.count}</span><p>{mode.detail}</p></div>)}</div>
    <p className="hv-live">扫频沿用中心波长选出的控制字，不会为每个波长重新选路；重新选路在模型替换复测中单独进行。</p>
  </div>;
}

function SweepExplorer() {
  const [points, setPoints] = useState(3);
  const records = 24 * 4 * points;
  return <div className="hv-card">
    <div className="hv-card-head"><strong>扫频记录数计算器</strong><span>24 种排列 × 4 个输入 × N 个波长</span></div>
    <label className="hv-range"><span>波长采样点 N</span><input type="range" min={1} max={21} step={1} value={points} onChange={event => setPoints(Number(event.target.value))} /><b>{points}</b></label>
    <div className="hv-counts">
      <div><span>当前排列</span><b>{4 * points}</b><em>1 排列 × 4 输入 × {points} 波长</em></div>
      <div><span>全排列中心</span><b>96</b><em>24 排列 × 4 输入</em></div>
      <div><span>全排列扫频</span><b>{records.toLocaleString()}</b><em>24 × 4 × {points} = {records.toLocaleString()} 条记录</em></div>
    </div>
    <p className="hv-live">示例 3 个波长得到 288 条；21 个波长（1540–1560 nm，步长 1 nm）得到 2,016 条。点“查看测试矩阵”可按排列和波长切换。</p>
  </div>;
}
