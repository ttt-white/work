import { useState } from 'react';
import { BookOpen, FilePlus2 } from 'lucide-react';
import type { ChatProviderResult, JSONValue } from '../../../../packages/plugin-sdk/src/sdk';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Label } from '../../ui/label';
import { Progress } from '../../ui/progress';
import { Switch } from '../../ui/switch';

type Procedure = NonNullable<ChatProviderResult['procedure']>;
type Item = Procedure['items'][number];
type Action = (op: 'document' | 'evidence', input: JSONValue) => void;
const keyOf = (item: Item) => JSON.stringify([item.ref, item.text, item.title, item.variant, item.requires]);

export function ChatProcedure({
  procedure,
  citations,
  action,
}: {
  procedure: Procedure;
  citations: ChatProviderResult['citations'];
  action: Action;
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [choice, setChoice] = useState('');
  const [flags, setFlags] = useState<string[]>([]);
  const checks = procedure.items.filter((item) => item.kind === 'check');
  const variants = [...new Set(checks.flatMap((item) => (item.variant ? [item.variant] : [])))];
  const switches = [...new Set(checks.flatMap((item) => (item.requires ? [item.requires] : [])))];
  const selected = variants.includes(choice) ? choice : variants[0];
  const visible = checks.filter(
    (item) => (!item.variant || item.variant === selected) && (!item.requires || flags.includes(item.requires)),
  );
  const done = visible.filter((item) => checked.has(keyOf(item))).length;
  const groups = new Map<string, Item[]>();
  for (const item of visible) {
    const key = item.title || '操作核对';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const cite = (ref: number | undefined) => {
    const source = ref ? citations?.[ref - 1] : undefined;
    return source ? (
      <Button variant="link" size="xs" aria-label={'查看引用 ' + ref} onClick={() => action('document', source.input)}>
        [{ref}]
      </Button>
    ) : null;
  };
  const heading: Record<string, string> = {
    step: '操作步骤',
    example: '配置示例',
    note: '关键约束',
    state: '状态流转',
    finish: '成功标准',
  };
  return (
    <section aria-label="流程指南" className="space-y-4 wrap-anywhere">
      <h3 className="font-semibold">{procedure.title}</h3>
      {procedure.items
        .filter((item) => item.kind === 'intro')
        .map((item, i) => (
          <p key={i}>
            {item.text}
            {cite(item.ref)}
          </p>
        ))}
      {!!checks.length && (
        <section aria-label="流程清单" className="space-y-3 rounded-md border p-3">
          <h4 className="font-medium">整体业务流程</h4>
          <div className="flex flex-wrap items-center gap-2">
            {variants.length > 1 &&
              variants.map((variant) => (
                <Button
                  key={variant}
                  size="toolbar"
                  variant={variant === selected ? 'secondary' : 'outline'}
                  aria-pressed={variant === selected}
                  onClick={() => setChoice(variant)}
                >
                  {variant}
                </Button>
              ))}
            {switches.map((flag) => (
              <Label key={flag} className="text-xs font-normal">
                <Switch
                  aria-label={'启用 ' + flag}
                  checked={flags.includes(flag)}
                  onCheckedChange={(on) =>
                    setFlags((previous) => (on ? [...previous, flag] : previous.filter((item) => item !== flag)))
                  }
                />
                启用 {flag}
              </Label>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <Progress
              aria-label="核对进度"
              aria-valuetext={'已核对 ' + done + ' / ' + visible.length}
              value={visible.length ? (done / visible.length) * 100 : 0}
            />
            <span role="status" className="shrink-0 text-xs tabular-nums">
              已核对 {done} / {visible.length}
            </span>
          </div>
          {[...groups].map(([title, items]) => (
            <div key={title} className="space-y-2">
              <h5 className="font-medium">{title}</h5>
              {items.map((item) => {
                const key = keyOf(item);
                return (
                  <div key={key} className="flex items-start gap-1">
                    <Label className="items-start text-sm font-normal">
                      <Checkbox
                        checked={checked.has(key)}
                        onCheckedChange={(value) =>
                          setChecked((previous) => {
                            const next = new Set(previous);
                            if (value === true) next.add(key);
                            else next.delete(key);
                            return next;
                          })
                        }
                      />
                      <span className={checked.has(key) ? 'text-muted-foreground line-through' : undefined}>{item.text}</span>
                    </Label>
                    {cite(item.ref)}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}
      {Object.entries(heading).map(([kind, title]) => {
        const items = procedure.items.filter((item) => item.kind === kind);
        if (!items.length) return null;
        return (
          <section key={kind} className="space-y-2">
            <h4 className="font-medium">{title}</h4>
            {kind === 'step' ? (
              <ol className="list-decimal space-y-2 pl-6">
                {items.map((item, i) => (
                  <li key={i}>
                    {item.title && <strong>{item.title} · </strong>}
                    {item.text}
                    {cite(item.ref)}
                  </li>
                ))}
              </ol>
            ) : (
              items.map((item, i) => (
                <p key={i} className="whitespace-pre-wrap">
                  {item.title && <strong>{item.title} · </strong>}
                  {item.text}
                  {cite(item.ref)}
                </p>
              ))
            )}
          </section>
        );
      })}
    </section>
  );
}

export function ChatMessageExtras({ result, busy, action }: { result: ChatProviderResult; busy: boolean; action: Action }) {
  const [selected, setSelected] = useState<string[]>([]);
  const evidence = result.citations
    ?.filter((c) => selected.includes(c.id) && c.evidence)
    .flatMap((c) => {
      const value = c.evidence;
      return value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value['refs']) ? value['refs'] : [];
    });
  return (
    <div className="mt-2 space-y-2">
      {!!result.citations?.length && (
        <div aria-label="消息引用" className="flex flex-col items-start gap-1">
          {result.citations.map((citation) => (
            <div key={citation.id} className="flex max-w-full items-start gap-1">
              {!busy && citation.evidence && (
                <Checkbox
                  className="mt-2 shrink-0"
                  aria-label={'选择证据 ' + citation.title}
                  checked={selected.includes(citation.id)}
                  onCheckedChange={(value) =>
                    setSelected((previous) =>
                      value === true ? [...previous, citation.id] : previous.filter((id) => id !== citation.id),
                    )
                  }
                />
              )}
              <Button
                size="sm"
                variant="ghost-muted"
                className="h-auto max-w-full min-w-0 justify-start text-left whitespace-normal"
                onClick={() => action('document', citation.input)}
              >
                <BookOpen className="shrink-0" />
                <span className="min-w-0 wrap-anywhere">
                  {citation.title}
                  {citation.detail && <span className="text-muted-foreground ml-1">{citation.detail}</span>}
                </span>
              </Button>
            </div>
          ))}
        </div>
      )}
      {result.warnings?.map((warning, i) => (
        <p key={i} className="text-muted-foreground text-xs">
          {warning}
        </p>
      ))}
      {result.evidence && !busy && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => action('evidence', evidence?.length ? { refs: evidence.slice(0, 12) } : result.evidence!)}
        >
          <FilePlus2 />
          创建任务草稿{selected.length ? ' · 已选 ' + selected.length : ''}
        </Button>
      )}
    </div>
  );
}
