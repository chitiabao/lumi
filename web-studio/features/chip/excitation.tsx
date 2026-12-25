import { useState } from 'react';
import type { ChipConfig } from '@/lib/contracts/generated';

export function Excitation({config:c,onChange}:{config:ChipConfig;onChange:(c:ChipConfig)=>void}) {
  const [polar,setPolar]=useState(false);
  const root=c.design.circuits.find(d=>d.id===c.design.root);
  const ports=root?.ports.filter(p=>p.direction==='in')??[];
  const test=c.test;
  return <fieldset className="cp-stack"><legend>相干激励 · TE₀</legend>
    <label>中心波长 nm<input type="number" value={test.centerNm} onChange={e=>onChange({...c,test:{...test,centerNm:Number(e.target.value)}})} /></label>
    <label>显示幅度与相位<input type="checkbox" checked={polar} onChange={e=>setPolar(e.target.checked)}/></label>
    {ports.map(({id})=>{
      const {re,im}=test.inputs[id]??{re:0,im:0};
      const amp=Math.hypot(re,im), angle=Math.atan2(im,re);
      const update=(a:number,b:number)=>onChange({...c,test:{...test,inputs:{...test.inputs,[id]:{re:a,im:b}}}});
      return <div key={id} className="cp-pair"><span>{id}</span>
        <input type="number" step="0.1" aria-label={`${id} ${polar?'幅度':'实部'}`} value={polar?+amp.toFixed(8):re} onChange={e=>{const n=Number(e.target.value); if(polar)update(n*Math.cos(angle),n*Math.sin(angle));else update(n,im)}}/>
        <input type="number" step={polar?15:0.1} aria-label={`${id} ${polar?'角度':'虚部'}`} value={polar?+(angle*180/Math.PI).toFixed(8):im} onChange={e=>{const n=Number(e.target.value); if(polar)update(amp*Math.cos(n*Math.PI/180),amp*Math.sin(n*Math.PI/180));else update(re,n)}}/>
      </div>;
    })}
    <small>{polar?'幅度 · 相位 °':'复振幅 · 实部 / 虚部'}　功率 = |a|²</small>
    {Object.entries(c.control.phases).map(([key,value])=>{
      const set=(phase:number)=>onChange({...c,control:{...c.control,phases:{...c.control.phases,[key]:phase}}});
      return <div className="cp-stack" key={key}><label>{key} 相位 rad<input type="number" step="any" aria-label="相对相位" value={value} onChange={e=>set(+e.target.value)}/></label>
        <input type="range" aria-label="调节相位" min={0} max={Math.PI*2} step="any" value={value} onChange={e=>set(+e.target.value)}/>
        <div className="cp-row">{[0,3,2,1].map(n=><button key={n} onClick={()=>set(n?Math.PI/n:0)}>{n===0?'0':n===1?'π':`π/${n}`}</button>)}</div></div>;
    })}
  </fieldset>;
}
