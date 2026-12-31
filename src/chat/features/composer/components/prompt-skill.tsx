import { Node } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Package } from 'lucide-react';
import { createContext, useContext } from 'react';
import { AGENT_NAMES } from '@/chat/data';
import { nodeSkill, promptLeafText, SKILL_NODE, skillLabel } from '@/chat/features/composer/lib/prompt-document';
import type { AgentId } from '@/chat/types';

export const PromptAgentContext = createContext<AgentId | null>(null);

function SkillPill({ node, selected }: NodeViewProps) {
  const agent = useContext(PromptAgentContext);
  const skill = nodeSkill(node);
  if (!skill) return null;
  const { token } = skill;
  const label = skillLabel(token);
  const inactive = skill.agent !== agent;
  const hint = inactive ? `当前按文本发送，切回 ${AGENT_NAMES[skill.agent]} 后恢复技能引用` : '';
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      <span
        dir="ltr"
        data-native-chat-skill={token}
        data-inactive={inactive || undefined}
        data-selected={selected}
        title={inactive ? `${token} · ${hint}` : token}
        className="border-border bg-secondary text-muted-foreground data-[selected=true]:ring-ring inline-flex max-w-full items-center gap-1 overflow-hidden rounded-full border px-1.5 align-baseline text-xs font-medium whitespace-nowrap data-inactive:border-dashed data-inactive:bg-transparent data-[selected=true]:ring-1"
      >
        <span className="sr-only">技能 {label} {hint}</span>
        <Package aria-hidden className="pointer-events-none size-3 shrink-0" />
        <span aria-hidden className="truncate">
          {label}
        </span>
      </span>
    </NodeViewWrapper>
  );
}

export const PromptSkill = Node.create({
  name: SKILL_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  priority: 1000,
  addAttributes: () => ({ skill: { default: null, rendered: false } }),
  addNodeView: () => ReactNodeViewRenderer(SkillPill),
  renderText: ({ node }) => promptLeafText(node),
  renderHTML: ({ node }) => ['span', {}, promptLeafText(node)],
  addKeyboardShortcuts() {
    const step =
      (direction: -1 | 1, remove = false) =>
      () => {
        const { view, state } = this.editor;
        const { selection } = state;
        if (view.composing || !selection.empty) return false;
        const neighbor = direction < 0 ? selection.$from.nodeBefore : selection.$from.nodeAfter;
        if (neighbor?.type.name !== SKILL_NODE) return false;
        // Leave bidirectional cursor movement to the editor.
        if (
          !remove &&
          (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(selection.$from.parent.textContent) ||
            getComputedStyle(view.dom).direction === 'rtl')
        )
          return false;
        const pos = selection.from;
        const other = pos + direction * neighbor.nodeSize;
        const tr = remove
          ? state.tr.delete(Math.min(pos, other), Math.max(pos, other))
          : state.tr.setSelection(TextSelection.create(state.doc, other));
        view.dispatch(tr.scrollIntoView());
        return true;
      };
    return { ArrowLeft: step(-1), ArrowRight: step(1), Backspace: step(-1, true), Delete: step(1, true) };
  },
});
