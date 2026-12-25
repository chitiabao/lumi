"use client";

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import matlab from "highlight.js/lib/languages/matlab";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import { Check, Copy, TriangleAlert } from "lucide-react";
import { memo, useDeferredValue, useEffect, useRef, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";
import "./markdown.css";

const highlighter = hljs.newInstance();
for (const [name, grammar] of Object.entries({ bash, css, javascript, json, matlab, python, sql, typescript, xml })) {
  highlighter.registerLanguage(name, grammar);
}
highlighter.registerAliases(["shell", "zsh"], { languageName: "bash" });

export function CopyButton({ text }: { text: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus("idle"), 1800);
  }

  const label = { idle: "复制", copied: "已复制", failed: "复制失败，请手动复制" }[status];
  const Icon = { idle: Copy, copied: Check, failed: TriangleAlert }[status];
  return (
    <button type="button" className="assistant-copy" data-status={status} title={label} aria-label={label} onClick={copy}>
      <Icon aria-hidden="true" size={14} />
      <span className="sr-only" role="status">{status !== "idle" && label}</span>
    </button>
  );
}

const CodeBlock = memo(function CodeBlock({ text, language }: { text: string; language: string }) {
  const highlighted = language && text.length <= 20000 && highlighter.getLanguage(language)
    ? highlighter.highlight(text, { language, ignoreIllegals: true }).value
    : null;

  return (
    <div className="assistant-code">
      <div className="assistant-code-bar">
        <span>{language || "代码"}</span>
        <CopyButton text={text} />
      </div>
      <pre>{highlighted
        ? <code dangerouslySetInnerHTML={{ __html: highlighted }} />
        : <code>{text}</code>}
      </pre>
    </div>
  );
});

const components: Components = {
  pre({ node, children }) {
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
    const content = code.children[0];
    const text = content?.type === "text" ? content.value.replace(/\n$/, "") : "";
    const classes = code.properties.className;
    const language = Array.isArray(classes)
      ? String(classes.find(name => String(name).startsWith("language-")) ?? "").slice(9)
      : "";
    return <CodeBlock text={text} language={language} />;
  },
  table({ children }) {
    return <div className="assistant-table"><table>{children}</table></div>;
  },
  a({ href, children, title }) {
    if (!href || !/^(https?:\/\/|mailto:)/i.test(href)) return <>{children}</>;
    return <a href={href} title={title} target="_blank" rel="noopener noreferrer nofollow">{children}</a>;
  },
  img({ alt }) {
    return alt ? <span>{alt}</span> : null;
  },
};

const MarkdownBody = memo(function MarkdownBody({ text }: { text: string }) {
  return (
    <div className="assistant-markdown">
      <ReactMarkdown
        skipHtml
        components={components}
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex, { trust: false, maxSize: 10, maxExpand: 500 }]]}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

export function Markdown({ text }: { text: string }) {
  const deferredText = useDeferredValue(text);
  return <MarkdownBody text={deferredText} />;
}
