import type { DeviceResult } from '@/lib/contracts/generated';
import type { Row } from '@/features/chip/routing';
import { initial, selectMatrix, type ChipGroup } from './data';
import { classify } from './intent';

export const labels = ['保持原样', '只换一处', '全部替换'];
export type Answer = { text: string; evidence?: string; next?: string };
type Cursor = ReturnType<typeof initial>;

function metrics(row: Row) {
  const loss = row.lossDb?.toFixed(3) ?? '不适用';
  const xt = row.xtDb?.toFixed(3) ?? (row.state === 'zero-leakage' ? '−∞' : '不适用');
  return `插损 ${loss} dB，串扰 ${xt} dB，${row.passed ? '达标' : '未达标'}`;
}

export function analyzeChip(groups: ChipGroup[], group: number, picked: Cursor, question: string,
  select: (group: number, focus: Cursor) => void): Answer {
  const q = question.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const [base, one] = groups;
  const intent = classify(q, ['compare', 'regression', 'loss', 'leakage', 'route']);
  const reset = /重置|复位/.test(q);
  const example = (intent === 'regression' && !/达标率|252|这条路径/.test(q)) || /新增.*(失败|不合格|未达标)|反例/.test(q);
  const scenario = reset ? 0 : example ? 1 : /全(部|片|都)?(替)?换|都换|换完|12处/.test(q) ? 2
    : /单换|换(掉)?(一|1)(处|个)?|只换|s1\/c1/.test(q) ? 1 : /基线|原样|不换|原始/.test(q) ? 0 : undefined;
  const next = scenario ?? group;
  const {report, config} = groups[next];
  const prev = report.matrices[picked.index];
  const target = q.match(/(?:^|\D)([1-4][、,·→-]?[1-4][、,·→-]?[1-4][、,·→-]?[1-4])(?!\d|nm|纳米)/)?.[1];
  const wavelength = q.match(/(\d+(?:\.\d+)?)(?:nm|纳米)/)?.[1] ?? (target ? q.replace(target, '') : q).match(/(?:^|\D)(1\d{3})(?!\d)/)?.[1];
  const input = q.match(/(?:in|输入(?:端口|端)?)(\d+)/)?.[1];
  const output = q.match(/(?:out|输出(?:端口|端)?)(\d+)/)?.[1];
  if (wavelength && !report.samples.includes(+wavelength)) return {text: '仅有 1540 至 1560 nm 的整数采样，已保留当前画面。'};
  if ((input && !/^[1-4]$/.test(input)) || (output && !/^[1-4]$/.test(output))) return {text:'输入和输出端口的编号均为 1 至 4。'};
  const order = target ? target.replace(/\D/g, '').split('').map(Number) : prev.target;
  if (new Set(order).size !== 4) return {text: '每个出口只能出现一次，请给出 1 至 4 的排列。'};
  const extreme = /最差|最坏|最大|最严重|最高|最强|worst/.test(q);
  const worst = extreme && /串扰|泄漏|漏光|xt|crosstalk/.test(q) ? 'xtDb'
    : extreme && /插损|损耗|衰减|loss/.test(q) ? 'lossDb'
    : intent === 'loss' ? 'lossDb' : intent === 'leakage' ? 'xtDb' : undefined;
  const specific = !!(target || wavelength || input || output);
  if (!intent && !specific && scenario === undefined && !worst && !/当前|解释|为什么|串扰|插损|达标|路径|控制字/.test(q)) {
    return {text:'我可以比较三组芯片、查找失败记录，或按排列、波长和端口读数。新设计与实时仿真需要完整版。', next:'查看 1555 nm，排列 3、1、4、2 的 IN2'};
  }
  let focus = reset ? initial(report) : specific ? selectMatrix(report, order, Number(wavelength ?? prev.wavelengthNm), input ? +input - 1 : picked.input) : picked;
  if (output) focus = {...focus, output: +output - 1};
  let heading = '';
  let follow = '对比三组达标率';
  // 导出时已校验三组记录按排列、波长和输入逐项对齐。
  if (example || worst) {
    let found = -1;
    let highest = -Infinity;
    report.records.forEach((row, i) => {
      if (wavelength && row.wavelengthNm !== +wavelength || target && row.target.join() !== order.join() ||
          input && row.inputId !== `IN${input}` || output && row.outputId !== `OUT${output}`) return;
      if (example && (!base.report.records[i].passed || row.passed)) return;
      const value = !worst ? 0 : row.state === 'zero-target' ? Infinity : row[worst];
      if (value !== null && value > highest) { highest = value; found = i; }
    });
    if (found < 0) return {text: '这组条件下没有符合要求的记录，画面未改变。', next:'找出一条新增失败的路径'};
    const row = report.records[found];
    focus = selectMatrix(report, row.target, row.wavelengthNm, found % 4);
    heading = example ? `同一条路径，原样时${metrics(base.report.records[found])}。只换 s1/c1 后，见下方记录。`
      : `已定位${specific ? '指定条件' : '全扫频'}下${worst === 'lossDb' ? '插损' : '串扰'}最差的目标路径。`;
    follow = next === 2 ? '保持原样，再看这条路径' : '全部替换后，这条路径达标吗？';
  } else if (!specific && (intent === 'compare' || scenario !== undefined || /252|对比|比较|多少.*达标/.test(q))) {
    const added = one.report.records.filter((row, i) => !row.passed && base.report.records[i].passed).length;
    const recovered = added - (one.failures - base.failures);
    heading = groups.map((g,i) => `${labels[i]}　${g.report.passed}/${g.report.tested} 种排列达标，${g.failures} 条失败`).join('\n') +
      `\n\n每组检查 ${report.records.length} 条记录。单换后新增 ${added} 条失败，同时有 ${recovered} 条恢复，净增 ${added-recovered} 条。固定控制表时，局部分光变化会改变后续干涉，单个器件的改善不能保证整片达标。`;
    follow = '找出一条新增失败的路径';
  }
  const {index, input: i, output: j} = focus;
  const m = report.matrices[index];
  const row = report.records[index * m.inputIds.length + i];
  const evidence = `${labels[next]} · ${m.target.join('·')} · ${m.wavelengthNm} nm\n${row.inputId} → ${m.outputIds[j]} 功率比 ${m.powers[i][j].toPrecision(6)}\n目标 ${row.outputId} · ${metrics(row)}`;
  if (!heading) heading = `控制字 ${m.word}，最强输出在 ${row.actual.join('、') || '无输出'}。目标路径须同时满足插损 ≤ ${config.rules.maxLossDb} dB、串扰 ≤ ${config.rules.maxXtDb} dB。串扰越负，其他出口的漏光相对越弱。`;
  if (next !== group || focus !== picked) select(next, focus);
  return {text: heading, evidence, next: follow};
}

export function analyzeXor(data: DeviceResult, id: string, index: number, question: string,
  select: (id: string, index: number) => void): Answer {
  const q = question.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const intent = classify(q, ['truth', 'interference', 'evolution', 'threshold']);
  const last = data.curve.length - 1;
  const nm = q.match(/(\d+(?:\.\d+)?)(?:nm|纳米)/)?.[1];
  if (nm && +nm !== 1550 || /(?:改|调|设).*(?:相位|门限|阈值)|(?:相位|门限|阈值).*(?:改|调|设)/.test(q)) return {text:'回放固定在 1550 nm，左右输入相位为 0° 和 180°，门限为 0.15。修改这些条件需要完整版重新求解。'};
  const round = q.match(/第?(\d+)轮/)?.[1];
  const reset = /重置|复位/.test(q);
  const best = /哪轮最好|最低损失|损失最小/.test(q);
  const frameIndex = reset || /回末轮|到最后|看末轮/.test(q) ? last : round ? +round : /初始|第一轮|回到开头/.test(q) ? (/第一轮/.test(q) ? 1 : 0)
    : best ? data.curve.reduce((a,b) => a.loss <= b.loss ? a : b).iteration : index;
  const frame = data.curve[frameIndex];
  if (!frame) return {text:`可查看第 0 至 ${last} 轮优化记录。`};
  const codes = q.match(/(?<!\d)[01]{2}(?!\d|轮)/g);
  let requested = codes?.length === 1 ? codes[0] : undefined;
  if (reset || /只开(启|打)?左|只打开左|仅左|左路单独|只留左/.test(q)) requested = '10';
  else if (/只开(启|打)?右|只打开右|仅右|右路单独|只留右/.test(q)) requested = '01';
  else if (/全关|都关|关.*(两路|双路|所有)|双关/.test(q)) requested = '00';
  else if (/全开|都打?开|双开|两路同时|开.*(两路|双路|两束)|双路|同时.*开/.test(q)) requested = '11';
  else if (!codes) {
    const bits = id.split('');
    for (const match of q.matchAll(/(打开|开启|关闭|开|关)(左|右)|(左|右)路?(打开|开启|关闭|开|关)/g)) {
      bits[(match[2] ?? match[3]) === '左' ? 0 : 1] = (match[1] ?? match[4]).includes('开') ? '1' : '0';
      requested = bits.join('');
    }
  }
  if (!intent && !requested && round === undefined && frameIndex === index && !/当前|为什么|对比|解释|真值|工况|干涉|相位|输出|亮|暗|门限/.test(q)) {
    return {text:'我可以开关左右光路、比较四种工况、回看指定轮次，或解释相消干涉。', next:'两路都打开，为什么反而变暗？'};
  }
  const selected = requested ?? id;
  const threshold = frame.terms[0].objective.threshold!;
  const truth = frame.cases.map((c,i) => `${c.id}　${c.total.toFixed(6)}　→　${Number(frame.terms[i].decision)}`).join('\n');
  const evidence = `第 ${frameIndex}/${last} 轮 · 当前 ${selected} · 门限 ${threshold}\n左右　输出功率比　逻辑\n${truth}`;
  const dual = frame.cases[3].total;
  const dimmer = dual < Math.min(frame.cases[1].total, frame.cases[2].total);
  const correct = frame.terms.every((t,i) => t.decision === (i === 1 || i === 2));
  let text = `以单路入射功率为 1，只有一路打开时应判为 1，两路相同应判为 0。第 ${frameIndex} 轮${correct ? '四项均符合' : '还未完全符合'}异或真值表。`;
  if (intent === 'threshold' || /学习|训练|拟合|最佳门限|最佳阈值/.test(q)) {
    const low = Math.max(frame.cases[0].total, frame.cases[3].total);
    const high = Math.min(frame.cases[1].total, frame.cases[2].total);
    if (high <= low) {
      text = `目标为 0 的最高功率为 ${low.toPrecision(5)}，目标为 1 的最低功率为 ${high.toPrecision(5)}。两类重叠，单个门限无法正确分开本轮四种工况。`;
    } else {
      // 一维最大间隔分类器，训练只使用所选轮次的四个标注样本。
      const split = (low + high) / 2;
      const other = data.curve.filter(point => point !== frame).flatMap(point => point.cases);
      const hits = (cut: number) => other.filter(c => (c.total > cut) === (c.id[0] !== c.id[1])).length;
      text = `用第 ${frameIndex} 轮的 4 个样本训练。低电平上界 ${low.toPrecision(5)}，高电平下界 ${high.toPrecision(5)}，取中点 ${split.toPrecision(5)} 作为最大间隔门限。\n\n其余轮次按功率大于门限判 1，学习门限答对 ${hits(split)}/${other.length}，原门限 ${threshold} 答对 ${hits(threshold)}/${other.length}。这些轮次来自同一次优化，不能代表新器件。画布仍用原门限。`;
    }
  } else if (intent === 'evolution' || best || /初末|优化|迭代/.test(q)) {
    text = `目标损失从初始 ${data.curve[0].loss.toPrecision(4)} 变为末轮 ${data.curve[last].loss.toPrecision(4)}。当前第 ${frameIndex} 轮为 ${frame.loss.toPrecision(4)}，满足 ${frame.terms.filter(t => t.met).length}/4 项优化目标。历史轮次只保存结构和读数，光场请看末轮。`;
  } else if (selected === '11' || intent === 'interference' || /干涉|变暗|相位|相消/.test(q)) {
    text = `左右输入相差 180°。相干光先叠加电场，再取模平方得到功率。${dimmer ? '在这一轮，两路在输出端相消，双开比任一单开都暗。' : '这一轮双开并未比每种单开都暗，可以切到末轮对照。'}输出端变暗不表示能量消失，单个端口的读数也不能确定其余能量的去向。`;
  }
  select(selected, frameIndex);
  return {text, evidence, next: frameIndex !== last ? '回到最后一轮，对比四种工况' : selected === '11' ? '只开右路，再看输出功率' : '两路都打开，为什么反而变暗？'};
}
