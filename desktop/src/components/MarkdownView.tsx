import { Check, Copy } from 'lucide-react';
import { type ComponentPropsWithoutRef, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';

interface MarkdownViewProps {
  content: string;
  streaming?: boolean;
}

function CodeBlock({
  className,
  children,
  ...rest
}: ComponentPropsWithoutRef<'code'>) {
  const [copied, setCopied] = useState(false);
  const match = /language-(\w+)/.exec(className ?? '');
  const isBlock = Boolean(match) || String(children).includes('\n');

  if (!isBlock) {
    return (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  }

  const rawText = String(children).replace(/\n$/, '');
  const lang = match?.[1] ?? 'text';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // 剪贴板不可用时静默忽略
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-white/10 bg-[#080a0f]/95 shadow-inner">
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.03] px-3 py-1.5 text-[11px] text-zinc-400">
        <span className="font-mono uppercase tracking-wider text-zinc-400">{lang}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-zinc-400 transition-colors hover:bg-white/10 hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">已复制</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="ra-scroll m-0 overflow-x-auto p-3.5 text-[12.5px] leading-relaxed">
        <code className={className} {...rest}>
          {children}
        </code>
      </pre>
    </div>
  );
}

export function MarkdownView({ content, streaming = false }: MarkdownViewProps) {
  const components = useMemo(
    () => ({
      code: CodeBlock,
      pre: ({ children }: ComponentPropsWithoutRef<'pre'>) => <>{children}</>,
      a: ({ href, children, ...rest }: ComponentPropsWithoutRef<'a'>) => (
        <a
          href={href}
          {...rest}
          onClick={(e) => {
            e.preventDefault();
            if (href && (href.startsWith('http://') || href.startsWith('https://'))) {
              void window.routerDesktop.openExternal(href);
            }
          }}
        >
          {children}
        </a>
      ),
    }),
    [],
  );

  return (
    <div className="ra-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components}>
        {content}
      </ReactMarkdown>
      {streaming && <span className="ra-stream-caret" aria-hidden="true" />}
    </div>
  );
}
