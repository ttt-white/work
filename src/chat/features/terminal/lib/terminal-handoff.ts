import type { AgentId } from '../../../types.ts';

export type TerminalHandoff = { prompt: string; status: 'waiting' | 'manual' };
export type ComposerScreen = {
  bracketedPaste: boolean;
  alternate: boolean;
  rows: string[];
  cursor?: { row: number; before: string; dimAfter: boolean };
  wrapped?: boolean[];
};

export function composerScreen(term: import('@xterm/xterm').Terminal): ComposerScreen {
  const b = term.buffer.active;
  const line = b.getLine(b.baseY + b.cursorY);
  let dimAfter = false;
  if (line) {
    for (let x = b.cursorX; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell?.getChars().trim()) continue;
      dimAfter = !!cell.isDim();
      if (!dimAfter) break;
    }
  }
  return {
    cursor: { row: b.cursorY, before: line?.translateToString(false, 0, b.cursorX) ?? '', dimAfter },
    wrapped: Array.from({ length: term.rows }, (_, i) => !!b.getLine(b.baseY + i)?.isWrapped),
    alternate: b.type === 'alternate',
    bracketedPaste: term.modes.bracketedPasteMode,
    rows: Array.from({ length: term.rows }, (_, i) => b.getLine(b.baseY + i)?.translateToString(true) ?? ''),
  };
}

const rule = /^\s*─{4,}\s*$/u;
const pasteChip =
  /^\[(?:paste #\d+(?: \+\d+ lines?)?|pasted (?:text(?: #\d+)?(?: \+\d+ lines?)?|content \d+ chars?|~?\d+ lines?)|已粘贴[^\]\r\n]*)\]$/i;
const busyPrompt =
  /allow (?:this|once)|would you like to (?:proceed|allow|run)|enter to confirm|esc(?:ape)? to (?:cancel|interrupt|stop)|ctrl\+c to (?:cancel|interrupt|stop)|需要授权|是否允许|按回车确认|按 esc (?:取消|停止|中断)/i;

// Read only the current input box. Text in history, an earlier paste chip or
// a prompt glyph in the transcript cannot prove that the live input is empty.
function composerText(agent: AgentId, frame: ComposerScreen): string | undefined {
  if (!hasAgentComposer(agent, frame) || busyPrompt.test(frame.rows.join('\n'))) return;
  const { rows, cursor, wrapped } = frame;
  const caret = cursor?.row ?? rows.length - 1;
  const from = (marker: RegExp) => {
    for (let i = caret; i >= 0; i--) if (marker.test(rows[i] ?? '')) return i;
    return -1;
  };
  let start: number;
  let end: number;
  let prefix: RegExp;
  if (agent === 'opencode') {
    if (!cursor) return;
    prefix = /^\s*┃ ?/u;
    if (!prefix.test(rows[caret] ?? '')) return;
    start = caret;
    while (start > 0 && prefix.test(rows[start - 1] ?? '')) start--;
    end = caret;
    while (end < rows.length && prefix.test(rows[end] ?? '')) end++;
    const box = rows.slice(start, end).map((row) => row.replace(prefix, '').trim());
    const spacer = box.lastIndexOf('');
    if (box[0] || caret <= start || caret >= start + spacer || spacer >= box.length - 1) return;
    const value = box.slice(1, spacer).join('\n').trim();
    if (!cursor.before.replace(prefix, '').trim() && /^(Ask anything|Run a command)(?:…|\.\.\.)(?: "[^"]*"?)?$/.test(value))
      return '';
    return value;
  }
  if (agent === 'pi' && cursor && from(rule) >= 0 && rows.slice(caret + 1).some((row) => rule.test(row))) {
    start = from(rule) + 1;
    end = rows.findIndex((row, i) => i > caret && rule.test(row));
    prefix = /^$/;
  } else {
    prefix = agent === 'codex' ? /^\s*› ?/u : agent === 'claude' ? /^\s*❯\u00a0/u : agent === 'cursor' ? /^\s*→ ?/u : /^\s*> ?/u;
    start = from(prefix);
    if (start < 0) return;
    const boundary = rows.findIndex(
      (row, i) =>
        i > start &&
        (rule.test(row) ||
          (agent === 'codex' && /·|\? for shortcuts/u.test(row)) ||
          (agent === 'claude' && /\? for shortcuts/u.test(row))),
    );
    end = boundary < 0 ? rows.length : boundary;
    if (cursor && (caret < start || caret >= end)) return;
  }
  let value = (rows[start] ?? '').replace(prefix, '');
  for (let i = start + 1; i < end; i++) value += (wrapped?.[i] ? '' : '\n') + rows[i];
  // Only ignore a dim suggestion when the caret precedes all the visible
  // text. Normal text to the right of a moved caret is still a user draft.
  if (
    cursor?.dimAfter &&
    caret === start &&
    !cursor.before.replace(prefix, '').trim() &&
    !rows.slice(start + 1, end).some((row) => row.trim())
  )
    return '';
  return value.trim();
}

export function composerMatches(agent: AgentId, frame: ComposerScreen, expected: string) {
  const value = composerText(agent, frame);
  if (value === undefined) return false;
  if (!expected) return !value;
  return value === expected || pasteChip.test(value);
}

// xterm has already decoded split UTF-8 and escape sequences. Inspect the live
// screen instead of trusting a marker from a previous frame in scrollback.
const startupDialog =
  /trust (?:this|the) (?:folder|project|directory|workspace)|do you trust|confirm (?:to continue|access)|信任此(?:工作区|文件夹|目录)|sign in to continue/i;
// Claude's first-run screens can use the same selection pointer as a
// composer. Require both a menu and its navigation footer, not quoted text.
// A numbered explanation (for example Claude's safety notes) isn't a menu.
// Only offer number keys around the active choice, or with explicit key hints.
export function terminalChoiceKeys(screen: string) {
  const lines = screen.split('\n');
  const choice = /^[\s│]*([>❯›]?)\s*([1-9])[.:)）]\s*/u;
  let pointer = lines.length - 1;
  while (pointer >= 0 && !lines[pointer]?.match(choice)?.[1]) pointer--;
  const keys = new Set<string>();
  if (pointer >= 0) {
    let first = pointer,
      last = pointer;
    while (first > 0 && choice.test(lines[first - 1]!)) first--;
    while (last + 1 < lines.length && choice.test(lines[last + 1]!)) last++;
    for (const line of lines.slice(first, last + 1)) keys.add(line.match(choice)![2]!);
  } else if (/(?:press|select|choose|输入|按)\s*(?:a number|[1-9](?:\s*[-–~至]\s*[1-9])?)/iu.test(lines.slice(-4).join(' '))) {
    for (const line of lines) {
      const digit = line.match(choice)?.[2];
      if (digit) keys.add(digit);
    }
  }
  if (/\b[yn]\s*\/\s*[yn]\b|\b[yn]\)\s*(?:yes|no)/i.test(screen)) {
    keys.add('y');
    keys.add('n');
  }
  return [...keys];
}

export function startupChoice(agent: AgentId, text: string) {
  if (agent !== 'claude') return false;
  const tail = text.trimEnd().split('\n').slice(-3).join(' ');
  return (
    (/^\s*[❯›]\s*\S/mu.test(text) && /(?:↑\s*\/\s*↓|arrow keys) to navigate\s*·\s*enter to (?:continue|select)/iu.test(tail)) ||
    (/choose the text style|select login method|let.s get started|security notes/i.test(text) &&
      /(?:press )?enter to (?:continue|select)/i.test(tail))
  );
}
export function hasAgentComposer(agent: AgentId, { bracketedPaste, alternate, rows }: ComposerScreen) {
  if (!bracketedPaste) return false;
  const text = rows.join('\n');
  if (startupDialog.test(text) || startupChoice(agent, text)) return false;
  switch (agent) {
    case 'claude':
      // A trust prompt has the same pointer, but lacks the non-breaking space.
      return rows.some((row) => /^\s*❯\u00a0/u.test(row));
    case 'codex':
      return rows.some(
        (row, index) => /^\s*›/u.test(row) && rows.slice(index + 1).some((footer) => /·|\? for shortcuts/u.test(footer)),
      );
    case 'opencode':
      return alternate && rows.some((row, index) => row.includes('╹') && rows[index - 1]?.includes('·'));
    case 'antigravity':
      return rows.some(
        (row, index) =>
          (row.includes('? for shortcuts') && !/\bchat[\s│]*\? for shortcuts/u.test(row)) ||
          (/^\s*>(?:\s+[\w-]+ mode:.*)?\s*$/u.test(row) &&
            rows[index - 1]?.includes('────────') &&
            rows[index + 1]?.includes('────────')),
      );
    case 'pi':
    case 'cursor':
      return text.trim().length > 0;
    default:
      return false;
  }
}

// A terminal must never interpret old tool output as a control sequence or an
// end-of-paste marker. Normalize newlines and expand tabs before framing.
export function terminalPromptText(text: string) {
  return Array.from(text.replace(/\r\n?/g, '\n').replaceAll('\t', '  '))
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code === 10 || (code >= 32 && (code < 127 || code > 159));
    })
    .join('')
    .trim();
}

export type DeliveryResult = 'draft' | 'submitted' | 'manual';

// There is only one attempt per fresh PTY. A restart, manual input or a missing
// composer cancels delivery. Never send Enter to an unseen startup dialog.
export function startTerminalHandoff({
  agent,
  prompt,
  guarded = false,
  screen,
  write,
  complete,
}: {
  agent: AgentId;
  prompt: string;
  guarded?: boolean;
  screen: () => ComposerScreen | null;
  write: (data: string) => Promise<void>;
  complete: (result: DeliveryResult) => void;
}) {
  const text = terminalPromptText(prompt);
  const timeout = agent === 'codex' || agent === 'opencode' ? 20_000 : 8_000;
  let done = false;
  let pasted = false;
  let priorEchoes = 0;
  const echoes = (rows: string[]) =>
    rows.filter(
      (row) => row.includes(text.slice(0, 8)) || /\[paste(?: #\d+|d (?:text|content \d+ chars?\]|~?\d+))|\[已粘贴/i.test(row),
    ).length;
  let sending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    done = true;
    clearTimeout(timer);
    clearTimeout(deadline);
  };
  const finish = (result: DeliveryResult) => {
    if (done) return;
    cancel();
    complete(result);
  };
  const deadline = setTimeout(() => finish('manual'), timeout);
  const check = async () => {
    timer = undefined;
    if (done || sending) return;
    const frame = screen();
    if (!frame || !text) return finish('manual');
    if (!pasted && !hasAgentComposer(agent, frame)) return;
    // Wait for a visibly empty composer before touching a reused PTY. If it
    // changes after the paste, leave the entire draft for manual inspection.
    if (guarded && !composerMatches(agent, frame, pasted ? text : '')) {
      if (pasted && composerText(agent, frame)) return finish('manual');
      return;
    }
    if (pasted) {
      // Wait for an echo or the TUI's collapsed multi-line paste pill. Some
      // versions redraw asynchronously. Leave an unconfirmed paste editable.
      if (!frame.bracketedPaste || startupDialog.test(frame.rows.join('\n')) || startupChoice(agent, frame.rows.join('\n')))
        return finish('manual');
      if (!guarded && echoes(frame.rows) <= priorEchoes) return;
      if (agent === 'claude') return finish('draft');
    }
    sending = true;
    try {
      if (pasted) {
        await write('\r');
        finish('submitted');
      } else {
        priorEchoes = echoes(frame.rows);
        await write('\x1b[200~' + text + '\x1b[201~');
        if (done) return;
        pasted = true;
        timer = setTimeout(check, 140);
      }
    } catch {
      finish('manual');
    } finally {
      sending = false;
    }
  };
  const rendered = () => {
    if (done || sending) return;
    if (timer !== undefined && (pasted || (agent !== 'pi' && agent !== 'cursor'))) return;
    clearTimeout(timer);
    timer = setTimeout(check, pasted ? 140 : agent === 'pi' || agent === 'cursor' ? 450 : 80);
  };
  return { rendered, cancel, interrupt: () => finish('manual') };
}
