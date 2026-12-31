import { createTwoFilesPatch } from 'diff';
import { useMemo } from 'react';
import { CopyButton, Patch } from '../shared/patch';
import { Sheet } from '../shared/ui';

export type FileShelf = { favorites: string[]; recent: string[] };
export function ConflictReview({ draft, disk, close }: { draft: string; disk: string; close: () => void }) {
  const comparison = useMemo(
    () => createTwoFilesPatch('电脑上的版本', '手机草稿', disk, draft, undefined, undefined, { timeout: 80, context: 3 }),
    [disk, draft],
  );
  return (
    <Sheet title="保存冲突对照" close={close}>
      <p className="hint">红色为电脑上的内容，绿色为手机草稿。关闭对照仍会保留草稿。</p>
      <CopyButton text={draft} label="复制手机草稿" />
      <div className="max-h-[50dvh] overflow-auto font-mono text-[0.8125rem] leading-5">
        {comparison ? (
          <Patch patch={comparison} initialWrap />
        ) : (
          <>
            <h3 className="section">电脑上的版本</h3>
            <pre className="mono">{disk}</pre>
            <h3 className="section">手机草稿</h3>
            <pre className="mono">{draft}</pre>
          </>
        )}
      </div>
    </Sheet>
  );
}
