import { useEffect, useRef, useState } from 'react';
import { ArrowUp, ArrowUpRight, PanelRightClose, Plus, Sparkles, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Answer } from './experiment';

const prompts = {
  chip: ['只换一处，找出最差串扰', '为什么单换反而多出 252 条失败？', '找出一条新增失败的路径', '全部替换，看 1555 nm 的 IN2'],
  xor: ['两路都打开，为什么反而变暗？', '只开右路，对比四种工况', '学习一个判决门限，用其他轮次验证', '回到第 0 轮，查看优化前后差异'],
};
const language = {expectedInputs: [{type:'text', languages:['zh']}], expectedOutputs: [{type:'text', languages:['zh']}]};
type Session = {prompt: (input: string, options: {signal: AbortSignal}) => Promise<string>; destroy: () => void};
const model = (globalThis as typeof globalThis & { LanguageModel?: {
  availability: (options: typeof language) => Promise<string>;
  create: (options: typeof language & {signal: AbortSignal}) => Promise<Session>;
}}).LanguageModel;
type Turn = Answer & {question: string; explanation?: string};

export function LabAssistant({kind, context, ask, close}: {
  kind: keyof typeof prompts; context: string; ask: (question: string) => Answer; close: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const active = useRef<AbortController | null>(null);
  const last = turns.at(-1);
  useEffect(() => {
    model?.availability?.(language).then(state => setAvailable(state === 'available')).catch(() => setAvailable(false));
    return () => active.current?.abort();
  }, []);
  useEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, busy, notice]);

  async function send(raw: string) {
    const question = raw.trim();
    if (!question || active.current) return;
    const answer = ask(question);
    const turn = {question, ...answer};
    setTurns(prev => [...prev, turn]);
    setDraft('');
    setNotice('');
    if (!available || !model) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setBusy(true);
    const timer = window.setTimeout(() => ctrl.abort(), 20000);
    let session: Session | undefined;
    try {
      session = await model.create({...language, signal: ctrl.signal});
      const history = turns.slice(-2).map(t => `${t.question}\n${t.evidence ?? t.text}`).join('\n');
      const explanation = await session.prompt(`你是 lumi 的光子实验助教。根据当前预计算回放用两句中文回答，指出一个可以核对的现象。只解释物理原理和实验依据，不虚构数值或操作，不能实时求解。无关问题说明范围。\n实验：${kind === 'chip' ? '4×4 光开关固定控制表' : '相干 XOR 门'}\n历史：${history}\n当前记录：${answer.evidence ?? context}\n分析：${answer.text}\n问题：${question}`, {signal: ctrl.signal});
      if (!ctrl.signal.aborted && explanation.trim()) setTurns(prev => [...prev.slice(0,-1), {...turn, explanation}]);
    } catch {
      setNotice(ctrl.signal.aborted ? '已停止生成，实验查询结果已保留。' : '浏览器大模型暂不可用，仍可继续查询实验。');
    } finally {
      window.clearTimeout(timer);
      session?.destroy();
      active.current = null;
      setBusy(false);
    }
  }
  const chip = kind === 'chip';
  return <div className="flex h-full min-h-0 flex-col bg-panel text-sm">
    <header className="flex min-h-11 shrink-0 items-center gap-1 border-b px-3">
      <h2 className="flex flex-1 items-center gap-2 font-semibold text-heading"><Sparkles size={15} className="text-accent-foreground"/>AI 助手</h2>
      <Button size="icon-sm" variant="ghost" disabled={busy} aria-label="新建对话" title="新建对话" onClick={() => {setTurns([]); setDraft(''); setNotice('');}}><Plus/></Button>
      <Button size="icon-sm" variant="ghost" aria-label="关闭 AI 助手" onClick={close}><PanelRightClose/></Button>
    </header>
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      {!last && <section className="flex min-h-full flex-col justify-center gap-3">
        <Sparkles size={22} className="text-accent-foreground"/>
        <h3 className="text-base font-semibold text-heading">{chip ? '哪条光路出了问题？' : '两束光会比一束更暗吗？'}</h3>
        <p className="leading-relaxed text-muted-foreground">{chip ? '我可以在三组扫频记录里查找异常，切换波长、排列与端口。' : '我可以帮你开关左右光路，比较输出功率和每一轮的判决。'}点选问题即可在画布上查看。</p>
        <div className="space-y-2">{prompts[kind].map(text => <button className="review-ai-prompt" key={text} onClick={() => void send(text)}>{text}<ArrowUpRight size={14}/></button>)}</div>
      </section>}
      <div role="log" aria-label="对话消息" className="space-y-5 [overflow-wrap:anywhere]">
        {turns.map((turn,i) => <article key={i} className="space-y-3 leading-relaxed">
          <p className="ml-auto w-fit max-w-[92%] rounded-xl bg-accent px-3 py-2 text-heading">{turn.question}</p>
          <p className="whitespace-pre-line">{turn.text}</p>
          {turn.evidence && <div className="rounded-lg border bg-card p-3 text-xs leading-5 tabular-nums">
            <p className="mb-1 text-accent-foreground">预计算记录</p><p className="whitespace-pre-line">{turn.evidence}</p>
          </div>}
          {turn.explanation && <div><small className="text-muted-foreground">浏览器大模型解读 · 以记录为准</small><p>{turn.explanation}</p></div>}
        </article>)}
      </div>
      {busy && <p role="status" className="mt-3 text-xs text-muted-foreground">浏览器大模型正在解读…</p>}
      {notice && <p role="status" className="mt-3 text-xs text-muted-foreground">{notice}</p>}
      {!busy && last?.next && <button className="review-ai-prompt mt-4" onClick={() => void send(last.next!)}>{last.next}<ArrowUpRight size={14}/></button>}
      {last && <button className="mt-3 text-xs text-accent-foreground min-[1320px]:hidden" onClick={close}>收起助手，查看画布</button>}
    </div>
    <div className="shrink-0 p-3 pt-1">
      <p className="mb-2 truncate text-xs text-muted-foreground">{context}</p>
      <form className="rounded-2xl border border-input bg-control p-2 focus-within:border-ring" onSubmit={e => {e.preventDefault(); void send(draft);}}>
        <textarea aria-label="给 AI 助手发消息" rows={2} maxLength={600} value={draft} onChange={e => setDraft(e.target.value)}
          placeholder={chip ? '试试「切到 1552 nm，查看 IN3」' : '试试「再打开右路」'} className="block w-full resize-none bg-transparent p-1 outline-none placeholder:text-muted-foreground"
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {e.preventDefault(); void send(draft);} }}/>
        <div className="flex items-center justify-between gap-1">
          <span className="px-1 text-xs text-muted-foreground" title="本地意图分类与数据查询，无需密钥。仅在浏览器已提供中文模型时附加生成式解读。">{available ? '本地意图识别 + 浏览器大模型' : '本地意图识别 · 实验查询'}</span>
          {busy ? <Button type="button" size="icon" variant="secondary" aria-label="停止回复" onClick={() => active.current?.abort()}><Square/></Button> :
            <Button type="submit" size="icon" className="rounded-full bg-heading text-panel" disabled={!draft.trim()} aria-label="发送消息"><ArrowUp/></Button>}
        </div>
      </form>
    </div>
  </div>;
}
