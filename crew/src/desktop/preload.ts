// The only door between the window and the app: the methods in api.ts and one stream of events.
import { contextBridge, ipcRenderer } from 'electron';
import { METHODS, type AppEvent } from './api.js';

const api: Record<string, unknown> = {
  on(fn: (e: AppEvent) => void) {
    const listener = (_e: unknown, event: AppEvent) => fn(event);
    ipcRenderer.on('crew:event', listener);
    return () => ipcRenderer.off('crew:event', listener);
  },
};

for (const m of METHODS)
  api[m] = async (...args: unknown[]) => {
    const r = (await ipcRenderer.invoke('crew:call', m, args)) as { ok: true; value: unknown } | { ok: false; error: string };
    if (!r.ok) throw new Error(r.error);
    return r.value;
  };

contextBridge.exposeInMainWorld('crew', api);
