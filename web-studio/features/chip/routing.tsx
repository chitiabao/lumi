import type { ChipConfig, ChipMatrix, ChipMetric, ChipRun } from '@/lib/contracts/generated';
import { Excitation } from './excitation';

export type Row=ChipMetric & {target:number[];path:string[];inputId:string;outputId:string;actual:string[];wavelengthNm:number;word:string;portPowers:Record<string,number>};
export type Report={matrices:ChipMatrix[];records:Row[];coverage:number;possible:number;tested:number;passed:number;states:{word:string;target:number[];matches:boolean;lossDb:number|null;xtDb:number|null}[];table:Record<string,string>;samples:number[];selection:string;worstLoss:Row;worstXt:Row};
export type Focus={id:string;index:number;input:number;output:number};
export const db=(n:number|null,zero=false)=>n===null?zero?'−∞':'不适用':Math.abs(n)<1e-12?'≈0':n.toFixed(3);
export function Routing({config:c,onChange,swap}:{config:ChipConfig;onChange:(v:ChipConfig)=>void;swap?:(input:number,output:number)=>void}){
  const {control,test,rules}=c;
  const edit=(patch:Partial<typeof control>)=>onChange({...c,control:{...control,...patch}});
  return <>
    <label>测试集<select value={test.mode} onChange={e=>onChange({...c,test:{...test,mode:e.target.value as typeof test.mode}})}>
      <option value="route">当前排列</option><option value="all">全部排列</option><option value="sweep">全排列扫频</option><option value="single">独立相干测试</option></select></label>
    {test.mode!=='single'&&<><h3>目标连接</h3>{control.target.map((t,i)=><label key={i}>IN{i+1} →<select aria-label={`IN${i+1} 目标`} value={t} onChange={e=>swap ? swap(i,+e.target.value) : edit({target:control.target.map((x,j)=>j===i?+e.target.value:x)})}>{control.target.map((_,j)=><option key={j} value={j+1}>OUT{j+1}</option>)}</select></label>)}
    {swap && <small>选择出口将自动交换两路目标，回放对应的已测排列。</small>}
    <label>手动控制字<input placeholder="自动选路" value={control.word} onChange={e=>edit({word:e.target.value})}/></label>
    <small>0 直通 · π　1 交叉 · 0<br/>手动控制仅固定当前目标排列</small>
    {Object.keys(control.table).length>0&&<button onClick={()=>edit({table:{}})}>解除固定控制表</button>}
    <label>单路功率<input type="number" value={test.power} onChange={e=>onChange({...c,test:{...test,power:+e.target.value}})}/></label>
    {test.mode==='sweep'&&<label>波长 nm<textarea aria-label="采样点" rows={4} key={test.wavelengths.join()} defaultValue={test.wavelengths.join(',')} readOnly={!!swap} onBlur={e=>!swap && onChange({...c,test:{...test,wavelengths:e.target.value.split(/[,，、\s]+/).filter(Boolean).map(Number)}})}/></label>}
    <h3>片上验收 · 不含光纤</h3>
    {(['maxLossDb','maxXtDb'] as const).map(k=><label key={k}>{k==='maxXtDb'?'串扰':'插损'} ≤ dB<input type="number" value={rules[k]} onChange={e=>onChange({...c,rules:{...rules,[k]:+e.target.value}})}/></label>)}</>}
    <details open={test.mode==='single'}><summary>相干测试与中心波长</summary><Excitation config={c} onChange={onChange}/></details>
  </>;
}

export function Matrix({run,report:r,config:c,focus,choose,stale}:{run:ChipRun;report:Report;config:ChipConfig;focus:Focus;choose:(f:Focus,row:Row)=>void;stale:boolean}){
  const {index,input,output}=focus, m=r.matrices[index], n=m.inputIds.length;
  const rows=r.records.slice(index*n,index*n+n), row=rows[input];
  function select(i:number,a=0,b=-1){const item=r.records[i*n+a];choose({id:run.taskId,index:i,input:a,output:b<0?item.target[a]-1:b},item)}
  const rules=stale?run.result.rules as ChipConfig['rules']:c.rules;
  const pass=(v:Row)=>v.lossDb!==null&&v.lossDb<=rules.maxLossDb&&(v.xtDb===null||v.xtDb<=rules.maxXtDb);
  const failures=r.records.filter(v=>!pass(v));
  const passed=r.tested-new Set(failures.map(v=>v.target.join())).size;
  const locate=(v:Row)=>select(r.matrices.findIndex(x=>x.word===v.word&&x.wavelengthNm===v.wavelengthNm&&x.target.join()===v.target.join()),m.inputIds.indexOf(v.inputId));
  return <><div className="cp-row cp-stats"><strong>拓扑 {r.coverage}/{r.possible}</strong><span>{r.states.length} 态 · {r.states.filter(x=>x.matches).length} 态输出吻合</span><span>已测 {r.records.length} 路</span><strong className={failures.length?'cp-fail':'cp-ok'}>达标 {passed}/{r.tested}</strong>
    <button onClick={()=>locate(r.worstLoss)}>最差插损 {db(r.worstLoss.lossDb)} dB</button>
    <button onClick={()=>locate(r.worstXt)}>最差串扰 {db(r.worstXt.xtDb,r.worstXt.state==='zero-leakage')} dB</button></div>
    <div className="cp-row"><select aria-label="查看测试矩阵" value={index} onChange={e=>select(+e.target.value)}>{r.matrices.map((v,i)=><option key={i} value={i}>{v.target.join(' · ')}　{v.wavelengthNm} nm</option>)}</select><code>{m.word}</code><span>目标 {row.inputId} → {row.outputId}　实际最强 {row.actual.join(' / ')||'无输出'}</span></div>
    <table className="cp-matrix"><thead><tr><th>输出 / 入射</th>{m.outputIds.map(x=><th key={x}>{x}</th>)}<th>插损 dB</th><th>串扰 dB</th></tr></thead><tbody>
    {m.powers.map((values,i)=><tr key={i}><th>{m.inputIds[i]}</th>{values.map((v,j)=><td key={j}><button aria-label={`${m.inputIds[i]} 到 ${m.outputIds[j]}`} aria-pressed={i===input&&j===output} title={String(v)} style={{background:`color-mix(in srgb, var(--chart-1) ${Math.min(v,1)*44+5}%, transparent)`}} onClick={()=>select(index,i,j)}>{v!==0&&v<.001?v.toExponential(2):v.toFixed(4)}</button></td>)}<td>{db(rows[i].lossDb)}</td><td>{db(rows[i].xtDb,rows[i].state==='zero-leakage')}</td></tr>)}</tbody></table>
    <p>{row.inputId} → {m.outputIds[output]}　功率比 {m.powers[input][output].toPrecision(6)}　{row.path.join(' → ')}　{pass(row)?'目标达标':row.state==='zero-target'?'目标零功率 · 失败':'目标未达标'}</p>
    <small>{r.selection}。理想无损模型接近零的泄漏受浮点精度限制。</small>
    <details><summary>控制表与选路依据</summary>{r.states.map(v=><div key={v.word}>{v.word} → {v.target.join(' ')}　{v.matches?'吻合':'偏离'}　IL {db(v.lossDb)} dB　XT {db(v.xtDb)} dB {r.table[v.target.join()]===v.word?'· 已选':''}</div>)}</details>
    {!!failures.length&&<details><summary>未通过 {failures.length} 路</summary>{failures.map((f,i)=><button key={i} onClick={()=>locate(f)}>{f.word} · {f.inputId} · {f.wavelengthNm} nm</button>)}</details>}
  </>;
}
