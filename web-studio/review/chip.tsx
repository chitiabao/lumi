import { useMemo, useState } from 'react';
import { ChipStudio } from '@/features/chip/studio';
import { useWorkspace } from '@/components/workbench/workspace';
import { initial, selectMatrix, type ChipGroup } from './data';
import { LabAssistant } from './assistant';
import { analyzeChip, labels } from './experiment';

export function Chip({ groups, onGuide }: { groups: ChipGroup[]; onGuide: () => void }) {
  const workspace = useWorkspace();
  const [group, setGroup] = useState(0);
  const [picked, choose] = useState(() => initial(groups[0].report));
  const { config, report } = groups[group];
  const matrix = report.matrices[picked.index];
  const targets = report.matrices.filter(m => m.wavelengthNm === matrix.wavelengthNm);
  const displayed = useMemo(() => ({...config, control:{...config.control, target:matrix.target}}), [config, matrix]);
  function swap(input: number, output: number) {
    const target = [...matrix.target];
    const other = target.indexOf(output);
    [target[input], target[other]] = [target[other], target[input]];
    choose(selectMatrix(report, target, matrix.wavelengthNm, input));
  }
  const taskId = `benes-${Object.keys(config.design.overrides).length}`;
  function reset() {
    setGroup(0);
    choose(initial(groups[0].report));
    workspace.setSelection('');
  }
  const controls = <div className="cp-study review-controls">
    <div className="device-switch" aria-label="固定控制表对照">
      {labels.map((label, i) => <button key={label} aria-pressed={i === group} onClick={() => setGroup(i)}>{label}</button>)}
    </div>
    <select className="studio-select" aria-label="目标排列" value={matrix.target.join()} onChange={e => choose(selectMatrix(report, e.target.value.split(',').map(Number), matrix.wavelengthNm, picked.input))}>
      {targets.map(({target}) => <option key={target.join()} value={target.join()}>{target.join(' · ')}</option>)}
    </select>
    <select className="studio-select" aria-label="查看波长" value={matrix.wavelengthNm} onChange={e => choose(selectMatrix(report, matrix.target, +e.target.value, picked.input))}>
      {report.samples.map(nm => <option key={nm} value={nm}>{nm} nm</option>)}
    </select>
    <span>{['偏差基线 · 0.78','s1/c1 · 1 处','全片 · 12 处'][group]}</span>
  </div>;
  const summary = <span className="review-summary">全扫频达标 / 未通过路径　{groups.map((g,i) => <span key={i} aria-current={i === group}>{labels[i]} {g.report.passed}/{g.report.tested} · {g.failures.toLocaleString('zh-CN')}</span>)}
    <small>本组固定控制表下，单换多出 {groups[1].failures - groups[0].failures} 条未达标记录</small>
  </span>;
  return <ChipStudio replay={{ config:displayed, onGuide, controls, summary, reset, swap, focus: {...picked, id: taskId}, choose,
    assistant: close => <LabAssistant kind="chip" close={close}
      context={`${labels[group]} · ${matrix.wavelengthNm} nm · IN${picked.input+1} → OUT${picked.output+1}`}
      ask={question => analyzeChip(groups, group, picked, question, (next, focus) => {
        setGroup(next);
        choose(focus);
        workspace.setSelection('');
      })}/>,
    run: { taskId, projectId: 'benes', revision: 1, designVersion: 1, solver: report.solver, source: 'archive', origin: 'benes_v1', result: report },
  }}/>;
}
