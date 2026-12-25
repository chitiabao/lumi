import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { chips } from '@/lib/api/chip';
import type { ChipComparison, ChipModelChange, ChipRun, ChipSnapshot } from '@/lib/contracts/generated';
import { Comparison, Experiments, locateRun } from './comparison';

const row={target:[1,3,2],word:'010',path:['a'],inputId:'i',outputId:'o',actual:['o'],wavelengthNm:1550,state:'zero-leakage' as const,lossDb:1,xtDb:null,passed:true};
const failed={...row,state:'zero-target',lossDb:null,passed:false};
const report:ChipComparison={kind:'fixed',reference:'',reasons:[],counts:{新增失败:1},
  before:{passed:1,worstLoss:row,worstXt:row},after:{passed:0,worstLoss:failed,worstXt:failed},
  rows:[{before:row,after:failed,category:'新增失败'}]};
const render=(patch:Partial<ChipComparison>)=>renderToStaticMarkup(<Comparison report={{...report,...patch}} locate={vi.fn()}/>);
const run:ChipRun={projectId:'p',revision:3,designVersion:2,taskId:'task',source:'live',solver:'s',origin:'',result:{}};
afterEach(()=>{vi.restoreAllMocks()});

it('只向当前项目展示固定入口，初始渲染不依赖历史矩阵',()=>{
  const props={saved:{projectId:'p',revision:4} as ChipSnapshot,baselineId:'',onBaseline:vi.fn(),onLocate:vi.fn(),onError:vi.fn(),onRevert:vi.fn()};
  const html=renderToStaticMarkup(<Experiments {...props} run={run}/>);
  expect(html).toContain('固定为基线 · r3');
  expect(html).toContain('历史普通运行');
  expect(renderToStaticMarkup(<Experiments {...props} run={{...run,projectId:'q'}}/>)).not.toContain('固定为基线');
});

it('保留服务端分类和零功率语义，控制字相同也区分重新选路',()=>{
  const html=render({});
  for(const value of ['固定条件对照','新增失败 1','达标排列 0/1','零泄漏','目标零功率','定位 1,3,2 · 1550 nm'])expect(html).toContain(value);
  expect(render({kind:'reroute'})).toContain('结果包含选路影响');
});

it('条件不符时只显示原因',()=>{
  const html=render({kind:'incompatible',reasons:['测试模式变化','实际控制表变化']});
  expect(html).toContain('测试模式变化；实际控制表变化');
  expect(html).not.toContain('新增失败');
});

it('相干输出显示参考、相位差与弱信号无定义',()=>{
  const html=render({reference:'out1',rows:[{port:'out2',beforePower:0,afterPower:1,beforePhase:null,afterPhase:0,deltaPhase:null}]});
  expect(html).toContain('相位参考 out1');
  expect(html).toContain('相位差 rad');
  expect(html.match(/无定义/g)).toHaveLength(2);
});

it('定位时按任务和完整光路键找回含端口功率的原始记录，拒绝错配',async()=>{
  const change={projectId:'p',revision:3} as ChipModelChange;
  const record={...row,portPowers:{o:1}};
  const result={...run,result:{records:[{...record,target:[1,2,3]},record]}};
  const load=vi.spyOn(chips,'exactRun').mockResolvedValue(result);
  const locate=vi.fn();
  await locateRun(change,'task',row,locate);
  expect(load).toHaveBeenCalledWith('p',3,'task');
  expect(locate).toHaveBeenCalledWith(record,result);
  await expect(locateRun(change,'other',row,locate)).rejects.toThrow('不符');
  await expect(locateRun(change,'task',{...row,word:'100'},locate)).rejects.toThrow('不符');
  expect(locate).toHaveBeenCalledTimes(1);
});
