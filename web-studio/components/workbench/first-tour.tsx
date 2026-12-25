"use client";

import { useEffect, useRef } from 'react';
import type { Driver, PopoverDOM } from 'driver.js';
import { BookOpen, Presentation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import 'driver.js/dist/driver.css';
import './first-tour.css';

type Domain = '工程中心' | '芯片' | '器件';
type Status = '未开始' | '进行中' | '已完成' | '已跳过';
const key = 'lumi:first-start-tour';
let sessionStatus: Status = '未开始';

export function readFirstTourStatus(storage?: Pick<Storage, 'getItem'>): Status {
  try {
    const value = (storage ?? window.localStorage).getItem(key);
    return value === '进行中' || value === '已完成' || value === '已跳过' ? value : '未开始';
  } catch { return sessionStatus; }
}

export function writeFirstTourStatus(status: Status, storage?: Pick<Storage, 'setItem'>) {
  try { (storage ?? window.localStorage).setItem(key, status); }
  catch { sessionStatus = status; }
}

export function shouldStart(status: Status) {
  return status === '未开始' || status === '进行中';
}

type Lesson = { target: string; title: string; description: string; diagram?: string[]; demo?: boolean };
export function lessons(domain: Domain): Lesson[] {
  const home = domain === '工程中心';
  const device = domain === '器件';
  return [
    { target: 'product', title: '首次开始 · 认识 lumi', description: '用 lumi 设计光子芯片，或单独研究一个器件。器件完成仿真和校准后，还能发布为模型，接到芯片上验证。', diagram: ['器件实验', '模型库', '芯片验证'] },
    ...(home ? [
      { target: 'example', title: '先打开一个范例', description: '点“打开示范工程”即可进入当前范例。用左右箭头切换范例，想研究单个结构也可以选顶栏的“独立器件实验”。' },
      { target: 'create', title: '从模板创建工程', description: '点“新建工程”，选择芯片或器件模板，填写名称和参数。预检通过后选“创建并进入工作台”。', diagram: ['选模板', '基础设置', '确认与启动'] },
      { target: 'search', title: '找回已有的设计', description: '在工程库按名称搜索，选“我的工程”继续已保存的设计，或选“内置草稿”从示例起步。点卡片打开工作台。' },
    ] : [
      { target: '.studio-open', title: '打开或新建工程', description: '点“打开工程”切换已保存的项目，标签页可保留多个设计。也可以点左上角 lumi 回工程中心，选择“新建工程”。' },
      { target: 'mode', title: device ? '设计与通光测试' : '保存当前设计', description: device ? '先在“器件设计”中运行。得到已完成结构后，切换到“通光测试”，只改变入射条件，观察同一结构的输出。' : '点“保存”记录当前修订。在“历史”可查看和恢复旧版。D 表示设计版本，r 表示工程修订。' },
      { target: 'inspector', title: '用左侧工具编辑', description: device ? '依次打开“设置”“端口”“工况”，核对网格、输入模式和波长。做逆向设计时再到“目标”设置功率或比例。' : '打开“工程”添加实例、连接端口，再到“仿真”设置激励或目标排列。点击左侧同一工具即可收起参数区。' },
    ]),
    { target: 'editor', title: device ? '练习 · 设置分光比例' : '练习 · 交换目标出口', description: device ? '以双输出分光器为例，点“切换比例”观察目标占比。练习独立于当前画布，实际设计时在“目标”中设置。' : '点“交换出口”，观察两路输入如何配对。练习不会改动工程。实际操作时，打开交换芯片，在“仿真”中设置排列。', demo: true },
    { target: '[data-run]', title: '检查参数，再运行', description: '看工作台顶栏。芯片先检查接线，器件先检查网格和资源。处理提示后点“运行仿真”或“运行优化”。', diagram: ['预检', '提交计算', '查看进度'] },
    { target: 'results', title: '怎样判断是否达标', description: device ? '在下方对照输出功率、目标和损失曲线。分光比例接近目标时，还要核对总透射率。' : '在下方看结果。芯片功率矩阵按输入行、输出列读取，选中一路核对插损和串扰。器件则对照输出功率与目标。', diagram: ['选工况', '读实测值', '对照阈值'] },
    { target: 'assistant', title: '让 AI 帮忙检查', description: '工作台左侧的“AI 助手”可以解释参数和结果。用“计划模式”先读方案，用“确认执行”逐项审阅。也可以全程手动操作。' },
    { target: 'help', title: '随时回来看', description: '点“帮助文档”搜索操作步骤和错误处理。点“首次开始”可重播教学。完成后，试试打开一个范例，检查输入和输出。' },
  ];
}

function addExample(container: HTMLElement, device: boolean) {
  const demo = document.createElement('div');
  demo.className = 'tour-example';
  demo.innerHTML = `<svg viewBox="0 0 276 74" aria-hidden="true">
    <text x="4" y="${device ? 41 : 21}">IN1</text>${device ? '' : '<text x="4" y="61">IN2</text>'}
    <path d="M40 ${device ? 37 : 17} C130 ${device ? 37 : 17} 146 17 230 17"/>
    <path d="M40 ${device ? 37 : 57} C130 ${device ? 37 : 57} 146 57 230 57"/>
    <text x="238" y="21">OUT1</text><text x="238" y="61">OUT2</text></svg>
    <div><span aria-live="polite"></span><button type="button">${device ? '切换比例' : '交换出口'}</button></div>`;
  const [a, b] = demo.querySelectorAll('path');
  let changed = false;
  function render() {
    if (device) {
      a.style.strokeWidth = changed ? '7' : '5';
      b.style.strokeWidth = changed ? '3' : '5';
    } else {
      a.setAttribute('d', `M40 17 C130 17 146 ${changed ? '57 230 57' : '17 230 17'}`);
      b.setAttribute('d', `M40 57 C130 57 146 ${changed ? '17 230 17' : '57 230 57'}`);
    }
    demo.querySelector('span')!.textContent = '目标示例 · ' + (device ? changed ? '70 / 30' : '50 / 50' : changed ? 'IN1 → OUT2' : 'IN1 → OUT1');
  }
  demo.querySelector('button')!.onclick = () => { changed = !changed; render(); };
  render();
  container.append(demo);
}

export function TourActions({ domain, active = true, onGuide }: { domain: Domain; active?: boolean; onGuide?: () => void }) {
  const actions = useRef<HTMLDivElement>(null);
  const replay = useRef<() => void>(undefined);
  useEffect(() => {
    const root = actions.current?.closest('[data-tour-root]');
    if (!active || !root || onGuide) return;
    let disposed = false;
    let starting = false;
    let tour: Driver | undefined;
    async function start() {
      if (starting || tour?.isActive()) return;
      starting = true;
      const { driver } = await import('driver.js');
      starting = false;
      if (disposed || document.querySelector('dialog[open], [role="dialog"][data-state="open"]')) return;
      const steps = lessons(domain).map(({ target, title, description, diagram, demo }) => {
        const selector = /^[a-z]+$/.test(target) ? `[data-tour="${target}"]` : target;
        const node = root?.querySelector(selector);
        const element = node && node.getClientRects().length ? node : undefined;
        return { element, popover: { title, description, onPopoverRender({ description: box, closeButton }: PopoverDOM) {
          closeButton.textContent = '跳过';
          if (demo) addExample(box, domain === '器件');
          if (diagram) {
            const row = document.createElement('div');
            row.className = 'tour-flow';
            for (const label of diagram) {
              const part = document.createElement('span');
              part.textContent = label;
              row.append(part);
            }
            box.append(row);
          }
        } } };
      });
      tour = driver({ steps, animate: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        disableActiveInteraction: true, overlayOpacity: .62, stageRadius: 8, stagePadding: 5,
        popoverClass: 'lumi-tour', showProgress: true, progressText: '{{current}} / {{total}}',
        nextBtnText: '下一步', prevBtnText: '上一步', doneBtnText: '完成', closeBtnLabel: '跳过首次教学',
        onDestroyed: (_, __, { reason }) => {
          if (reason === 'done') writeFirstTourStatus('已完成');
          if (reason === 'close' || reason === 'escape' || reason === 'overlay') writeFirstTourStatus('已跳过');
        },
      });
      writeFirstTourStatus('进行中');
      tour.drive();
    }
    replay.current = start;
    const frame = requestAnimationFrame(() => { if (shouldStart(readFirstTourStatus())) void start(); });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      replay.current = undefined;
      tour?.destroy();
    };
  }, [active, domain, onGuide]);

  const home = domain === '工程中心';
  return <div className="tour-actions flex items-center gap-1" data-tour="help" ref={actions}>
    <Button asChild variant="ghost" size="sm"><a href={onGuide ? '?help=1&from=studio' : '/help?from=studio'} target="_blank" rel="noopener" aria-label="帮助文档" title="帮助文档（新标签页）"><BookOpen/><span>{home ? '帮助文档' : '帮助'}</span></a></Button>
    <Button variant="ghost" size="sm" onClick={onGuide ?? (() => replay.current?.())} aria-label="重新播放首次开始教学" title="首次开始"><Presentation/><span>{home ? '首次开始' : '教学'}</span></Button>
  </div>;
}
