import type { Editor } from '@tiptap/react';
import type { JSONContent } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { PickedSkill } from './slash-picker';

export const getEditorText = (editor: Editor): string =>
  editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', promptLeafText);

export const SKILL_NODE = 'promptSkill';

function titleWords(name: string) {
  return name
    .split(/[-_]/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function skillLabel(token: string) {
  const name = token.replace(/^[$/](?:skill:)?/, '');
  const colon = name.indexOf(':');
  return colon > 0 ? `${titleWords(name.slice(colon + 1))} (${titleWords(name.slice(0, colon))})` : titleWords(name) || name;
}

export function nodeSkill(node: ProseMirrorNode): PickedSkill | null {
  if (node.type.name !== SKILL_NODE) return null;
  const skill: PickedSkill | null = node.attrs['skill'];
  return typeof skill?.token === 'string' && skill.token.length > 0 ? skill : null;
}

export function promptLeafText(node: ProseMirrorNode): string {
  return node.type.name === 'hardBreak' ? '\n' : (nodeSkill(node)?.token ?? '');
}

// Store the exact occurrences picked in the editor. Identically spelled, typed text stays literal.
export function promptSkills(doc: ProseMirrorNode): PickedSkill[] {
  const picks: PickedSkill[] = [];
  let offset = 0;
  doc.forEach((block) => {
    block.forEach((node) => {
      const skill = nodeSkill(node);
      if (skill) picks.push({ ...skill, offset });
      offset += (node.text ?? promptLeafText(node)).length;
    });
    offset++;
  });
  return picks;
}

export function promptDocument(text: string, picks: readonly PickedSkill[] = []): JSONContent {
  const paragraphs: JSONContent[] = [];
  let content: JSONContent[] = [];
  const append = (plain: string) => {
    plain.split('\n').forEach((line, index) => {
      if (index) {
        paragraphs.push({ type: 'paragraph', content });
        content = [];
      }
      if (line) content.push({ type: 'text', text: line });
    });
  };
  let cursor = 0;
  for (const { offset, ...skill } of picks) {
    if (offset === undefined || offset < cursor || !skill.token || !text.startsWith(skill.token, offset)) continue;
    append(text.slice(cursor, offset));
    content.push({ type: SKILL_NODE, attrs: { skill } });
    cursor = offset + skill.token.length;
  }
  append(text.slice(cursor));
  paragraphs.push({ type: 'paragraph', content });
  return { type: 'doc', content: paragraphs };
}

// A skill occupies one editor position but its whole token in the string used by the picker and agent.
export function promptTextPosition(doc: ProseMirrorNode, offset: number): number {
  let position = 1;
  for (let i = 0; i < doc.childCount; i++) {
    const block = doc.child(i);
    for (let j = 0; j < block.childCount; j++) {
      const node = block.child(j);
      const length = (node.text ?? promptLeafText(node)).length;
      if (offset < length) return node.isText ? position + offset : position;
      offset -= length;
      position += node.nodeSize;
    }
    if (!offset || i === doc.childCount - 1) return position;
    offset--;
    position += 2;
  }
  return position;
}
