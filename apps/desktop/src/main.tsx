import './platform/webview';
// Stylesheets, in this order: the layer order first, then Astryx (reset, components), the kAI theme built from
// src/theme/kaiTheme.ts, the theme's font (Figtree), and the page-level rules in the lowest layer.
import './theme/layers.css';
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './theme/kai.css';
import '@astryxdesign/theme-neutral/fonts.css';
import './theme/app.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router';
import { App } from './app/App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </StrictMode>,
);
