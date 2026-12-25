// The phone page: the same window as on a laptop, with a sign-in in front.
import '@fontsource-variable/bricolage-grotesque/wght.css';
import '@fontsource-variable/instrument-sans/wght.css';
import '@fontsource-variable/martian-mono/wght.css';
import '../desktop/renderer/styles.css';
import './connect.js'; // before the window, which looks for its connection when it loads
import { createRoot } from 'react-dom/client';
import { App, Net } from '../desktop/renderer/App.js';
import { Login } from './Login.js';

createRoot(document.getElementById('root')!).render(
  <Net>
    <App first={<Login />} />
  </Net>,
);
