import { createRoot } from 'react-dom/client';
import { Kit } from './work-ui';
import './work-ui-plugin.css';
createRoot(document.getElementById('root')!).render(<Kit plugin />);
