import { useEffect, useState } from 'react';
import DOMPurify from 'dompurify';
import { type FileTabState, useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { WorkspaceImage } from '../../files/components/workspace-file-preview';

type Result = { content: string; dark: boolean; url?: string; error?: string };
async function vectorImage(source: string, diagram: boolean) {
  let svg = source;
  if (diagram) {
    if (source.length > 100000) throw new Error('图表源码超过 10 万个字符，请切换至源码查看');
    const { renderAsync } = await import('pele/lazy');
    const result = await renderAsync(source.trim(), {
      links: false,
      images: false,
      maxEdges: 500,
      limit: 100000,
      fontFamily: 'system-ui, sans-serif',
      responsive: false,
    });
    svg = result.svg;
  }
  // Never mount workspace markup in the application DOM. SVG image mode
  // also prevents the file from loading remote scripts, fonts or images.
  const clean = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['foreignObject', 'script', 'iframe', 'animate', 'set', 'animateMotion', 'animateTransform'],
    RETURN_DOM_FRAGMENT: true,
  });
  const root = clean?.firstElementChild;
  if (!(root instanceof SVGSVGElement) || clean?.childElementCount !== 1) throw new Error('无法解析 SVG 图像');
  if (diagram) {
    const colors = getComputedStyle(document.documentElement);
    for (const [name, token] of Object.entries({
      bg: 'background',
      fg: 'foreground',
      muted: 'muted-foreground',
      line: 'muted-foreground',
      surface: 'secondary',
      'surface-alt': 'accent',
      border: 'border',
      accent: 'chart-2',
      critical: 'destructive',
    })) {
      const value = colors.getPropertyValue('--' + token).trim();
      if (value) root.style.setProperty('--pele-' + name, value);
    }
  }
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(root));
}
export default function VectorPreview({ tab, content, diagram }: { tab: FileTabState; content: string; diagram: boolean }) {
  const { actions, shell } = useShell();
  const dark = diagram && shell.theme === 'dark';
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    let current = true;
    void vectorImage(content, diagram).then(
      (url) => {
        if (current) setResult({ content, dark, url });
      },
      (err) => {
        if (current) setResult({ content, dark, error: err instanceof Error ? err.message : '无法绘制图表' });
      },
    );
    return () => {
      current = false;
    };
  }, [content, dark, diagram]);
  if (result?.content !== content || result.dark !== dark)
    return (
      <div role="status" className="file-pane-status">
        正在加载预览…
      </div>
    );
  if (!result.url)
    return (
      <div className="file-pane-status" role="alert">
        <span className="max-w-full break-words">{result.error}</span>
        <Button size="xs" variant="outline" onClick={() => actions.setEditorMode(tab.id, 'source')}>
          查看源码
        </Button>
      </div>
    );
  return <WorkspaceImage vector tab={tab} src={result.url} version={content} size={new TextEncoder().encode(content).length} />;
}
