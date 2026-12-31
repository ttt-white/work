import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfirmProvider, useConfirm } from '../../src/chat/mobile/shared/confirm';
import { Header, Sheet } from '../../src/chat/mobile/shared/ui';
import './work-ui-mobile.css';

function Demo() {
  const [scope, setScope] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [result, setResult] = useState('尚未执行');
  const ask = useConfirm(scope);
  return (
    <>
      <Header title="移动交互样板" />
      <div className="flex flex-col gap-4 p-4">
        <input className="field" aria-label="手机输入" placeholder="16px 字号，48px 高度" />
        <button className="action" onClick={() => setSheet(true)}>
          文件操作
        </button>
        <button className="action secondary" onClick={() => setScope((n) => n + 1)}>
          切换上下文
        </button>
        <output role="status">{result}</output>
        {sheet && (
          <Sheet title="文件操作" close={() => setSheet(false)}>
            <button
              className="action"
              onClick={async () => {
                const accepted = await ask('未保存的修改将被放弃。', {
                  title: '关闭文件',
                  confirmLabel: '放弃修改',
                  destructive: true,
                });
                setResult(accepted ? '已放弃' : '已保留');
              }}
            >
              关闭文件
            </button>
          </Sheet>
        )}
      </div>
    </>
  );
}
createRoot(document.getElementById('root')!).render(
  <main className="phone">
    <ConfirmProvider>
      <Demo />
    </ConfirmProvider>
  </main>,
);
