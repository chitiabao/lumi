"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { ArrowLeft, BookOpen, ChevronRight, Menu, Search } from 'lucide-react';
import { defaultHelpArticle, helpArticles, helpCategories, searchHelp } from './content';
import { HelpVisual } from './visuals';
import './help.css';

function subscribe(callback: () => void) {
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

export default function HelpPage() {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const location = useSyncExternalStore(subscribe, () => window.location.href, () => '');
  const url = location ? new URL(location) : null;
  const activeId = url?.hash.slice(1).split('/')[0];
  const active = helpArticles.find(article => article.id === activeId) ?? defaultHelpArticle;
  const fromStudio = url?.searchParams.get('from') === 'studio' && document.referrer.startsWith(`${url.origin}/`);
  const visible = searchHelp(query);
  const articleRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!location || !activeId) return;
    const target = document.getElementById(window.location.hash.slice(1)) ?? articleRef.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [location, activeId]);

  function selectArticle(id: string) {
    setExpanded(false);
    setQuery('');
    if (id === active.id) {
      articleRef.current?.focus();
      articleRef.current?.scrollIntoView();
    }
  }

  return <main className="help-page">
    <header className="help-header">
      <div className="help-brand"><BookOpen size={20} aria-hidden="true" /><span>lumi</span><i aria-hidden="true" />帮助文档</div>
      {fromStudio ? <button className="help-back" onClick={() => window.close()}><ArrowLeft size={16} aria-hidden="true" />返回原页面</button>
        : <Link className="help-back" href="/"><ArrowLeft size={16} aria-hidden="true" />工程中心</Link>}
    </header>
    <div className="help-layout">
      <aside className="help-sidebar" aria-label="帮助分类">
        <button className="help-toggle" disabled={!location} aria-expanded={expanded} aria-controls="help-catalog" onClick={() => setExpanded(!expanded)}><Menu size={16}/>{expanded ? '收起目录' : '浏览目录与搜索'}</button>
        <div id="help-catalog" data-open={expanded}>
          <label className="help-search"><Search size={15} aria-hidden="true" /><span className="sr-only">搜索帮助文章</span><input type="search" disabled={!location} value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索功能、步骤或错误提示" /></label>
          <nav className="help-nav" aria-label="文章目录">
            {helpCategories.map(category => {
              const articles = visible.filter(article => article.category === category);
              if (!articles.length) return null;
              return <section key={category} className="help-category"><h2>{category}</h2>
                {articles.map(article => <a key={article.id} href={`#${article.id}`} aria-current={article.id === active.id ? 'page' : undefined} onClick={() => selectArticle(article.id)}>{article.title}<ChevronRight size={14} aria-hidden="true" /></a>)}
              </section>;
            })}
            {!visible.length && <p className="help-empty" role="status">没有匹配的文章。试试“网格”或“复测”。</p>}
          </nav>
        </div>
      </aside>
      <article className="help-article" ref={articleRef} id={active.id} tabIndex={-1} aria-labelledby="help-title">
        <div className="help-breadcrumb"><span>帮助文档</span><ChevronRight size={14} aria-hidden="true" /><span>{active.category}</span></div>
        <header className="help-article-header"><h1 id="help-title">{active.title}</h1><div>{active.summary}</div></header>
        <div className="help-content">
          <nav className="help-toc" aria-label="当前文章目录"><strong>本文内容</strong>{active.sections.map((section, i) => <a key={section.title} href={`#${active.id}/${i}`}>{section.title}</a>)}</nav>
          <div className="help-sections">{active.sections.map((section, i) =>
            <section key={section.title} id={`${active.id}/${i}`} tabIndex={-1}>
              <h2>{section.title}</h2>
              {section.paragraphs?.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
              {section.figures?.map((figure, index) => <figure key={`${figure.visual ?? figure.src ?? 'figure'}-${index}`} className="help-figure">
                {figure.kind === 'image' && figure.src ? <div className="help-shot">
                  <a href={figure.src} target="_blank" rel="noreferrer" aria-label="打开原尺寸截图">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={figure.src} alt={figure.alt ?? figure.caption ?? ''} loading="lazy" />
                  </a>
                  {figure.callouts?.map((callout, i) => <span key={callout.text} className="help-callout" style={{ left: `${callout.x}%`, top: `${callout.y}%` }}>{i + 1}</span>)}
                </div> : figure.kind === 'visual' && figure.visual ? <HelpVisual name={figure.visual} /> : null}
                {(figure.caption || figure.callouts?.length) && <figcaption>
                  {figure.caption && <span>{figure.caption}</span>}
                  {!!figure.callouts?.length && <ol className="help-callouts">{figure.callouts.map((callout, i) =>
                    <li key={callout.text}><a href={figure.src} target="_blank" rel="noreferrer"><b>{i + 1}</b>{callout.text}</a></li>)}</ol>}
                </figcaption>}
              </figure>)}
              {section.steps && <ol>{section.steps.map(step => <li key={step}>{step}</li>)}</ol>}
              {section.terms && <dl className="help-terms">{section.terms.map(item =>
                <div key={item.term}><dt>{item.term}</dt><dd>{item.text}</dd></div>)}</dl>}
              {section.notes?.map(note => <p key={note} className="help-note">{note}</p>)}
              {section.links && <div className="help-links">{section.links.map(link => <Link key={link.href} href={link.href}>{link.label}<ChevronRight size={15} aria-hidden="true" /></Link>)}</div>}
            </section>)}
          </div>
        </div>
      </article>
    </div>
  </main>;
}
