import '@/styles/index.css';
// Editor and shell preferences are read as their modules load.
import '@/chat/app/migrate-storage';
import { primeWorkspace } from '@/chat/app/initial-workspace';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';

// Run after component handlers so right-click and keyboard menus still open.
document.addEventListener('contextmenu', (event) => {
  if (event.target instanceof Element && event.target.matches(':read-write')) return;
  event.preventDefault();
});

primeWorkspace();
createRoot(document.getElementById('root')!).render(<App />);
