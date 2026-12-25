import '@fontsource-variable/bricolage-grotesque/wght.css';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/martian-mono/wght.css';
import './styles.css';
import { createRoot } from 'react-dom/client';
import { App, Net } from './App.js';

createRoot(document.getElementById('root')!).render(
  <Net>
    <App />
  </Net>,
);
