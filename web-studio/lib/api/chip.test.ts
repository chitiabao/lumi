import { expect,it } from 'vitest';
import fixture from '../../../schema/fixtures/chip.json';
import { chipSnapshot } from '../contracts/chip';
import { matches, sameConditions, sameData } from './chip';
import { findDraft } from '@/features/templates/drafts';

it('4×4 草稿保存时对象字段重排不使结果过期，端口排列变更仍须重算',()=>{
  const draft=findDraft('draft-benes')!;
  if (!('design' in draft)) throw new Error('缺少芯片范例');
  const saved=JSON.parse(JSON.stringify(draft),(_,v)=>v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v);
  expect(sameData(draft,saved)).toBe(true);
  expect(sameConditions(draft,saved)).toBe(true);
  saved.control.target.reverse();
  expect(sameConditions(draft,saved)).toBe(false);
});

it('快速切换和迟到响应不能跨项目、版本、序号覆盖',()=>{
  const s=chipSnapshot.parse(fixture.snapshot);
  const j={taskId:'t',status:'complete',done:1,total:1,projectId:s.projectId,revision:s.revision};
  expect(matches(j,s,1,2)).toBe(false);
  expect(matches({...j,projectId:'other'},s,2,2)).toBe(false);
  expect(matches({...j,revision:3},s,2,2)).toBe(false);
  expect(matches(j,s,2,2)).toBe(true);
  const c=s.config;
  expect(sameConditions(c,{...c,view:{dx:9}})).toBe(true);
  expect(sameConditions(c,{...c,test:{...c.test,centerNm:1551}})).toBe(false);
  expect(sameConditions(c,{...c,rules:{...c.rules,maxLossDb:c.rules.maxLossDb+1}})).toBe(false);
  expect(sameConditions(c,{...c,control:{...c.control,word:'100000'}})).toBe(false);
});
