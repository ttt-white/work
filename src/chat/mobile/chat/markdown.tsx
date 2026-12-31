import { Check, Copy, WrapText } from 'lucide-react';
import { memo, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

function CodeBlock({ children }: { children?: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState('');
  const copy = async () => {
    const text = code.current?.textContent;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text.replace(/\n$/, ''));
      setCopied('已复制');
    } catch {
      setCopied('请长按选择代码');
    }
  };
  return (
    <div className="bg-panel my-2 overflow-hidden rounded-xl border">
      <div className="text-sub flex items-center justify-between border-b pl-3 text-xs">
        <span role="status">{copied || '代码'}</span>
        <div className="flex">
          <button
            className="icon aria-pressed:text-accent"
            aria-label="代码自动换行"
            aria-pressed={wrap}
            onClick={() => setWrap((v) => !v)}
          >
            <WrapText size={17} />
          </button>
          <button className="icon" aria-label="复制代码" onClick={() => void copy()}>
            {copied === '已复制' ? <Check size={17} /> : <Copy size={17} />}
          </button>
        </div>
      </div>
      <pre
        ref={code}
        className={
          'overflow-auto p-3 font-mono text-[0.8125rem] leading-5 ' +
          (wrap ? 'wrap-anywhere whitespace-pre-wrap' : 'whitespace-pre')
        }
      >
        {children}
      </pre>
    </div>
  );
}

// Model output and project Markdown are untrusted. No embedded HTML, remote
// images, automatically opened URLs, custom protocol handlers or footnote jumps.
const components: Components = {
  pre: CodeBlock,
  img: ({ alt }) => <span className="text-sub">[图片 · {alt || '未加载'}]</span>,
  a: ({ href, children }) =>
    href && /^https:\/\//i.test(href) ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="w-max max-w-none border-collapse text-sm">{children}</table>
    </div>
  ),
};

export default memo(function Answer({ text }: { text: string }) {
  // Avoid constructing an unbounded Markdown tree on memory-limited phones.
  if (text.length > 100000) return <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>;
  return (
    <div className="reading">
      <Markdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {text}
      </Markdown>
    </div>
  );
});
