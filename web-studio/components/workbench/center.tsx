"use client";

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, CircuitBoard, GalleryHorizontalEnd, LayoutGrid, List, Plus, Search, Waves } from 'lucide-react';
import { useWizard } from '@/features/templates/wizard';
import { drafts, featured } from '@/features/templates/drafts';
import type { Config } from '@/features/templates/catalog';
import { Button } from '@/components/ui/button';
import { TourActions } from './first-tour';
import { devices } from '@/lib/api/projects';
import { chips, type Summary } from '@/lib/api/chip';
import { FeaturedChip } from './featured-chip';
import { ModelPreview, type PreviewData } from './model-preview';
import s from './center.module.css';

type Project = Summary & { kind: 'chip' | 'device' };
const kindOf = (config: Config) => 'design' in config ? 'chip' : 'device';
const filters = ['全部', '我的工程', '内置草稿'] as const;
const examples = drafts.map(d => ({ ...d, kind: kindOf(d.config), name: d.config.name }));

function Showcase() {
  const [index, setIndex] = useState(0);
  const slide = featured[index];
  const href = `/${kindOf(slide.config)}/draft-${slide.id}`;
  return <section className={s.hero} data-tone={slide.tone} aria-label="精选范例">
    <Link href={href} className={s.art} aria-label={`打开${slide.config.name}`} tabIndex={-1}>
      <FeaturedChip config={slide.config}/>
    </Link>
    <div className={s.copy} aria-live="polite">
      <div className={s.eyebrow}><GalleryHorizontalEnd size={16}/>精选范例<span/>0{index + 1} / 0{featured.length}</div>
      <h2>{slide.config.name}</h2>
      <p>{slide.description}</p>
      <Link className={s.launch} data-tour="example" href={href}>打开示范工程<ArrowRight size={16}/></Link>
    </div>
    <div className={s.carousel}>
      <button aria-label="上一个范例" onClick={() => setIndex((index + featured.length - 1) % featured.length)}><ChevronLeft/></button>
      {featured.map((item, i) => <button key={item.id} aria-label={`预览${item.config.name}`} aria-pressed={index === i} onClick={() => setIndex(i)}><i/></button>)}
      <button aria-label="下一个范例" onClick={() => setIndex((index + 1) % featured.length)}><ChevronRight/></button>
    </div>
  </section>;
}

function ProjectCard({ item }: { item: Project | typeof examples[number] }) {
  const saved = 'projectId' in item;
  const { name, kind } = item;
  const link = useRef<HTMLAnchorElement>(null);
  const [snapshot, setSnapshot] = useState<PreviewData | null>();
  useEffect(() => {
    if (!saved) return;
    let active = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const preview = kind === 'chip' ? chips.open(item.projectId, item.revision)
        : devices.preview(item.projectId, item.revision);
      preview.then(data => {
        if (active) setSnapshot(data);
      }, () => { if (active) setSnapshot(null); });
    }, { rootMargin: '180px' });
    observer.observe(link.current!);
    return () => { active = false; observer.disconnect(); };
  }, [item, kind, saved]);
  const config = saved ? snapshot?.config : item.config;
  const href = `/${kind}/` + (saved ? `${encodeURIComponent(item.projectId)}?revision=${item.revision}` : `draft-${item.id}`);
  const nm = config && ('design' in config ? config.test.centerNm : config.cases[0].wavelength);
  const Icon = kind === 'chip' ? CircuitBoard : Waves;
  return <Link ref={link} href={href} className={s.card} data-tone={saved ? kind === 'chip' ? 'blue' : 'mint' : item.tone}>
    <div className={s.thumb}>
      <div className={s.legend}><span><Icon size={14}/>{kind === 'chip' ? '芯片' : '器件'}</span>{nm && <small>{nm} nm</small>}</div>
      {config ? <ModelPreview config={config} structure={snapshot?.structure}/> : <span>{snapshot === null ? '预览暂不可用' : '正在读取设计…'}</span>}
    </div>
    <div className={s.meta}>
      <h3 title={name}>{name}</h3>
      <p>{saved ? `我的工程 · D${item.designVersion} · r${item.revision}` : `内置草稿 · ${item.stage}`}</p>
      <ArrowUpRight size={17}/>
    </div>
  </Link>;
}

export function ProjectCenter({ samples = [], onGuide }: { samples?: typeof examples; onGuide?: () => void } = {}) {
  const { show, wizard } = useWizard();
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<typeof filters[number]>('全部');
  const [search, setSearch] = useState('');
  const [list, setList] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    Promise.allSettled([chips.list(), devices.list()]).then(results => {
      if (!active) return;
      const failed: string[] = [];
      setProjects(results.flatMap((result, i) => {
        if (result.status === 'rejected') { failed.push(i ? '器件' : '芯片'); return []; }
        return result.value.map(item => ({ ...item, kind: i ? 'device' as const : 'chip' as const }));
      }));
      setError(failed.length ? `未能读取已保存的${failed.join('和')}工程` : '');
      setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);
  const items = [...(filter === '内置草稿' ? [] : projects), ...(filter === '我的工程' ? [] : [...samples, ...examples])]
    .filter(item => `${item.name} ${item.kind === 'chip' ? '芯片' : '器件'}`.toLowerCase().includes(search.trim().toLowerCase()));
  return <main className={s.center} data-tour-root>
    <header className={s.header}>
      <div className={s.bar}>
        <div className={s.brand} data-tour="product"><svg width="32" height="32" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 14c4 0 4-10 8-10s3 16 7 16c3 0 3-7 5-7M2 19C8 19 8 7 14 7c4 0 4 4 8 4" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"/></svg>lumi</div>
        <h1>工程中心</h1>
        <Link href="/device/new" title="独立器件实验" aria-label="独立器件实验"><Waves/><span>独立器件实验</span></Link>
        <TourActions domain="工程中心" onGuide={onGuide} />
        <Button size="lg" data-tour="create" onClick={() => show('blank')}><Plus/>新建工程</Button>
      </div>
    </header>
    {wizard}
    <div className={s.content}>
      <Showcase/>
      <section aria-label="工程库">
        <div className={s.toolbar}>
          <h2>工程库</h2>
          <div className={s.filters}>{filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
          <label className={s.search} data-tour="search"><Search size={16}/><input type="search" placeholder="搜索工程" aria-label="搜索工程" value={search} onChange={e => setSearch(e.target.value)}/></label>
          <div className={s.views}>
            <button aria-label="网格视图" title="网格视图" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid/></button>
            <button aria-label="列表视图" title="列表视图" aria-pressed={list} onClick={() => setList(true)}><List/></button>
          </div>
        </div>
        {error && filter !== '内置草稿' && <p className={s.warning} role="status">{error}<button disabled={loading} onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>{loading ? '读取中…' : '重新加载'}</button></p>}
        <div className={s.gallery} data-list={list}>
          {items.map(item => <ProjectCard key={'projectId' in item ? `${item.kind}-${item.projectId}-${item.revision}` : item.id} item={item}/>)}
        </div>
        {!items.length && <div className={s.empty} role="status">
          {loading && filter !== '内置草稿' ? '正在读取工程…' : search.trim() ? <>没有匹配的工程<button onClick={() => setSearch('')}>清空搜索</button></> : <>{!error && '暂无保存的工程'}<button onClick={() => setFilter('内置草稿')}>浏览内置草稿</button></>}
        </div>}
      </section>
    </div>
  </main>;
}
