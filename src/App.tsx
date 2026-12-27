import { AppShell } from '@/chat/components/app-shell';
import { TooltipProvider } from '@/chat/ui/tooltip';
import { ChatProvider } from '@/chat/store';

function App() {
  return (
    <ChatProvider>
      <TooltipProvider>
        <AppShell />
      </TooltipProvider>
    </ChatProvider>
  );
}

export default App;
