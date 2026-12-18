/**
 * Paint Studio harness: the real EditorApp, opened on the Paint view (or Home with ?view=home,
 * or the video editor's Captions panel with ?view=captions), in a plain browser.
 *
 *   npx vite --config .verify/paint.config.ts   →  http://localhost:5183/paint.html
 */

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorApp, createAppStore } from '@opencut/ui';
import type { PlatformBridge } from '@opencut/core';

const bridge: PlatformBridge = {
  platform: 'desktop',
  openProjectDialog: async () => null,
  saveProject: async () => null,
  loadProject: async () => {
    throw new Error('unused');
  },
  recentProjects: async () => [],
  importDialog: async () => [],
  probeMedia: async () => {
    throw new Error('unused');
  },
  generateThumbnail: async () => '',
  resolveMediaUrl: (src) => src,
  resolveDroppedFile: () => null,
  chooseExportPath: async () => null,
  createEncoder: async () => {
    throw new Error('unused');
  },
  notify: () => {},
};

const view = new URLSearchParams(location.search).get('view') ?? 'paint';
const store = createAppStore(bridge);
if (view === 'captions') {
  store.getState().setView('editor');
  store.getState().setActivePanel('captions');
} else store.getState().setView(view as 'paint' | 'home');
(window as unknown as { __store: typeof store }).__store = store;
const host = document.getElementById('root')!;
createRoot(host).render(createElement(EditorApp, { store }));
