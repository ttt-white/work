import { createContext, useContext, type ReactNode } from 'react';
import type { ChatMessage } from '../../../types';
/** Shared slots: declarative providers supply validated JSON, trusted React panels supply React nodes. */
export type ChatExtension = {
  title: string;
  placeholder: string;
  toolbar: ReactNode;
  body?: ((message: ChatMessage) => ReactNode | undefined) | undefined;
  message: (message: ChatMessage) => ReactNode;
  reply: boolean;
  stop?: (() => void) | undefined;
  canRetry?: ((messageId: string) => boolean) | undefined;
  retry?: ((messageId: string) => void) | undefined;
};
export const ChatExtensionContext = createContext<ChatExtension | null>(null);
export const useChatExtension = () => useContext(ChatExtensionContext);
