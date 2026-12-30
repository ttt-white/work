import { createRoot } from 'react-dom/client';
import { Kit } from './work-ui';
import './work-ui-host.css';
createRoot(document.getElementById('root')!).render(
  <main className="grid h-full grid-cols-2 items-start overflow-auto">
    <Kit />
    <iframe title="插件样板" src="./work-ui-plugin.html" className="h-full min-h-0 w-full border-l" />
  </main>,
);
