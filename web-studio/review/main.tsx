import '@/app/globals.css';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Download, KeyRound, Laptop, X } from 'lucide-react';
import { ProjectCenter } from '@/components/workbench/center';
import { WorkspaceRoute } from '@/components/workbench/route';
import { DeviceStudio } from '@/features/device/studio';
import { Button } from '@/components/ui/button';
import HelpPage from '@/app/help/page';
import { helpArticles } from '@/app/help/content';
import { Chip } from './chip';
import { LabAssistant } from './assistant';
import { analyzeXor } from './experiment';
import { data, navigate, chip, device, guide } from './offline';
import './review.css';

const samples = [
  { id:'benes', kind:'chip' as const, name:data.chip[0].config.name, config:data.chip[0].config, tone:'violet', stage:'可交互 · 固定控制表' },
  { id:'xor', kind:'device' as const, name:'相干 XOR 光逻辑门', config:data.xor.config, tone:'cyan', stage:'可交互 · 四种工况' },
];
const replay = { onGuide:guide, navigate, projects:[
  {kind:'chip' as const, id:'draft-benes', selection:'', content:<Chip groups={data.chip} onGuide={guide}/>},
  {kind:'device' as const, id:'draft-xor', selection:'', content:<DeviceStudio replay={data.xor} replayAssistant={({id, index, select, close}) =>
    <LabAssistant kind="xor" context={`工况 ${id} · 第 ${index} 轮`} close={close}
      ask={question => analyzeXor(data.xor, id, index, question, select)}/>}/>},
] };
const packages = [
  { name:'Lite 轻量离线版', size:'约 3.2 MB', note:'离线打开两个样例，无需联网', file:'lumi-Lite-Setup-x64.exe' },
  { name:'Full 完整版', size:'约 87 MB', note:'自由编辑光路、实时求解、逆向优化与模型入库', file:'lumi-Full-Setup-x64.exe' },
];
let shotCache: { chip: string; xor: string } | null = null;
function sampleShots() {
  if (shotCache) return shotCache;
  const images: Record<string,string> = JSON.parse(document.getElementById('help-images')!.textContent!);
  const blob = (src: string) => URL.createObjectURL(new Blob(
    [Uint8Array.from(atob(images[src].split(',')[1]), c => c.charCodeAt(0))], { type:'image/png' }));
  return shotCache = { chip: blob('/help/chip-workbench.png'), xor: blob('/help/device-results.png') };
}
function Guide({ close, limited }: { close: () => void; limited: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const shots = sampleShots();
  function open(url:string) { close(); navigate(url); }
  const previews = [shots.chip, shots.xor];
  const hints = [
    '24 种排列 × 21 个波长，三组对照逐路核对',
    '四种工况直接切换，看两路同开时输出骤降',
  ];
  const tips = ['只换一处，找出最差串扰', '两路都打开，为什么反而变暗？'];
  return <dialog ref={ref} aria-labelledby="guide-title" onCancel={close} className="review-dialog m-auto rounded-xl border bg-panel p-5 text-foreground shadow-xl backdrop:bg-black/55">
    <header className="flex items-start justify-between gap-2">
      <h2 id="guide-title" className="text-base font-semibold text-heading">{limited ? '交互原型体验范围' : '欢迎使用 lumi 在线体验版'}</h2>
      <Button size="icon-sm" variant="ghost" aria-label="关闭引导" onClick={close}><X/></Button>
    </header>
    <p className="mt-2 leading-relaxed text-muted-foreground">{limited
      ? '在线版开放预计算回放：新建工程、编辑光路、实时求解、逆向优化与模型入库需要在桌面完整版中完成。'
      : '线上开放两个可交互样例：光场、功率与结果矩阵都来自真实仿真的预计算回放，AI 助手在本机运行、无需密钥。点击卡片即可进入工作台亲自操作。'}</p>
    {samples.map(({id,name},i) => <button className="review-launch" key={id} onClick={() => open(i ? device : chip)}>
      <img className="review-shot" src={previews[i]} alt={i ? '相干 XOR 器件工作台界面预览' : '4×4 光交换芯片工作台界面预览'}/>
      <span className="review-launch-body">
        <strong>{name}</strong>
        <small>{hints[i]}</small>
        <small className="review-launch-tip">试着问「{tips[i]}」</small>
      </span>
      <ArrowRight size={16}/>
    </button>)}
    <section className="review-packages" aria-label="完整安装包">
      <h3>完整安装包在社区帖中下载</h3>
      <p>TRAE 社区「TRAE 大学生创造力大赛」专区 · 学习科研赛道 · lumi 帖的「作品体验」小节，可下载以下两个安装包。</p>
      <ul>{packages.map(({name,size,note,file}) => <li key={file}>
        <Download size={15}/>
        <span><strong>{name}<em>{size}</em></strong><small>{note}</small></span>
        <code>{file}</code>
      </li>)}</ul>
      <p className="review-note"><Laptop size={14}/><span>已知支持环境：Windows x64（已在 Windows 11 验证），安装包已内置 Python 3.11 与 Node 运行时，无需另装依赖；macOS 与 Linux 暂未提供安装包。</span></p>
      <p className="review-note"><KeyRound size={14}/><span>完整版可在工作台「模型设置」填写服务地址、模型 ID 与密钥，接入 OpenAI 兼容或 Anthropic 兼容的 AI 服务。</span></p>
    </section>
    <footer className="mt-4 flex items-center justify-end"><Button variant="outline" onClick={close}>{limited ? '返回当前页面' : '先浏览工程中心'}</Button></footer>
  </dialog>;
}
function currentPage() {
  const path = location.hash.slice(1);
  return path === chip || path === device ? path : '/';
}
function Review() {
  const [page, setPage] = useState(currentPage);
  const [dialog, setDialog] = useState<'welcome'|'limit'|null>('welcome');
  useEffect(() => {
    function change() { setPage(currentPage()); setDialog(null); window.scrollTo(0,0); }
    function show() { setDialog('limit'); }
    window.addEventListener('hashchange', change);
    window.addEventListener('lumi:guide', show);
    return () => { window.removeEventListener('hashchange', change); window.removeEventListener('lumi:guide', show); };
  }, []);
  return <>
    {page === '/' ? <ProjectCenter samples={samples} onGuide={guide}/> : <WorkspaceRoute kind={page === chip ? 'chip' : 'device'} id={page.split('/')[2]} replay={replay}/>}
    {dialog && <Guide limited={dialog === 'limit'} close={() => setDialog(null)}/>}
  </>;
}
const root = createRoot(document.getElementById('root')!);
if (new URLSearchParams(location.search).has('help')) {
  helpArticles.find(article => article.id === 'ai-assistant')?.sections.unshift({
    title: '交互体验版 · 两个实验可以直接提问',
    paragraphs: ['在工作台点「AI 助手」，输入「只换一处，找出最差串扰」或「打开双路，对比四种工况」。本地意图分类器会查询预计算记录、联动画布，无需配置密钥。下文的模型设置、编辑和实时求解适用于完整版。'],
  });
  const images: Record<string,string> = JSON.parse(document.getElementById('help-images')!.textContent!);
  for (const article of helpArticles) for (const section of article.sections) for (const figure of section.figures ?? []) {
    if (figure.src) {
      const bytes = Uint8Array.from(atob(images[figure.src].split(',')[1]), c => c.charCodeAt(0));
      figure.src = URL.createObjectURL(new Blob([bytes], {type:'image/png'}));
    }
  }
  root.render(<HelpPage/>);
} else root.render(<Review/>);
