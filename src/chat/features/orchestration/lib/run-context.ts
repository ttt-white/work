import { createContext } from 'react';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';

export const RunContext = createContext<{ catalog: WorktreeCatalog; approval: boolean; open: (id: string) => void } | null>(null);
