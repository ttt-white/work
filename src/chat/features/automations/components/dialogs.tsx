import { useId, useRef, useState } from 'react';
import { pickerRule, scheduleLabel, type AutomationTemplate } from '@/chat/features/automations/lib/automations';
import { Button } from '@/chat/ui/button';
import { Checkbox } from '@/chat/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/chat/ui/dialog';

const confirmation = 'max-h-[calc(100dvh-3rem)] max-w-[420px] gap-3';

export function DeleteAutomationDialog({
  name,
  busy,
  cancel,
  confirm,
}: {
  name: string;
  busy: boolean;
  cancel: () => void;
  confirm: (remember: boolean) => void;
}) {
  const [remember, setRemember] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) cancel();
      }}
    >
      <DialogContent
        className={confirmation}
        showClose={!busy}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          button.current?.focus();
        }}
      >
        <DialogHeader className="gap-0.5">
          <DialogTitle className="pr-8 text-[15px] leading-snug font-semibold wrap-anywhere">删除“{name}”？</DialogTitle>
          <DialogDescription className="text-muted-foreground text-[13px] leading-normal">
            将删除其运行历史记录，工作区会保留。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-wrap">
          <div className="mr-auto flex items-center gap-2">
            <Checkbox
              id={id}
              disabled={busy}
              checked={remember}
              onCheckedChange={(value) => setRemember(value === true)}
              className="data-[state=unchecked]:border-muted-foreground"
            />
            <label htmlFor={id} className="text-muted-foreground text-[13px]">
              不再询问
            </label>
          </div>
          <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
            取消
          </Button>
          <Button ref={button} size="sm" variant="destructive" disabled={busy} onClick={() => confirm(remember)}>
            删除
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DraftDecision({
  decision,
  name,
  trigger,
  cancel,
  confirm,
}: {
  decision: 'discard' | AutomationTemplate;
  name: string;
  trigger: HTMLElement | null;
  cancel: () => void;
  confirm: () => void;
}) {
  const template = decision === 'discard' ? null : decision;
  const keep = useRef<HTMLButtonElement>(null);
  const keepButton = (
    <Button ref={keep} size="sm" variant={template ? 'ghost' : 'default'} onClick={cancel}>
      继续编辑
    </Button>
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        className={confirmation}
        showClose={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          keep.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus({ preventScroll: true });
          }
        }}
      >
        <DialogHeader className="gap-0.5">
          <DialogTitle className="text-[15px] leading-snug font-semibold">
            {template ? '替换当前草稿？' : '放弃未保存的更改？'}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-[13px] leading-normal wrap-anywhere">
            {template
              ? '此操作会替换自动化的名称、提示词、计划和宽限期。'
              : name.trim()
                ? '对“' + name.trim() + '”的更改将丢失。'
                : '关闭编辑器将删除此草稿。'}
          </DialogDescription>
        </DialogHeader>
        {template && (
          <div className="bg-(--work-field) grid gap-1 rounded-md p-3 wrap-anywhere">
            <p className="text-sm font-medium">{template.name}</p>
            <p className="text-muted-foreground text-xs">{scheduleLabel(pickerRule(template.schedule))}</p>
            <p className="mt-1 text-xs leading-relaxed whitespace-pre-wrap">{template.prompt}</p>
          </div>
        )}
        <DialogFooter>
          {template ? (
            <>
              {keepButton}
              <Button size="sm" onClick={confirm}>
                使用模板
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={confirm}>
                放弃
              </Button>
              {keepButton}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
