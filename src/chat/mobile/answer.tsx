import { Component, lazy, Suspense, type ReactNode } from 'react';
const Markdown = lazy(() => import('./markdown'));

// Switching versions or going offline while the optional renderer is loading
// must not discard the terminal, unsaved file or the text of the answer.
class Fallback extends Component<{ children: ReactNode; fallback: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
export function Answer({ text, live = false }: { text: string; live?: boolean }) {
  const plain = <p className="wrap-anywhere whitespace-pre-wrap">{text}</p>;
  if (live) return plain;
  return (
    <Fallback fallback={plain}>
      <Suspense fallback={plain}>
        <Markdown text={text} />
      </Suspense>
    </Fallback>
  );
}
