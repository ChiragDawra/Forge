import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string, arg?: unknown) => ipcRenderer.invoke(channel, arg);
const on = (channel: string, fn: (data: any) => void) => {
  const h = (_e: unknown, d: unknown) => fn(d);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('crew', {
  detect: () => invoke('detect'),
  saveProfile: (p: unknown) => invoke('profile:save', p),
  addConnector: (c: unknown) => invoke('connector:add', c),
  host: (o: unknown) => invoke('host', o),
  join: (o: unknown) => invoke('join', o),
  setOrchestrator: (o: unknown) => invoke('orchestrator', o),
  plan: (goal: string) => invoke('plan', goal),
  run: (plan: unknown) => invoke('run', plan),
  answer: (id: string, ok: boolean) => invoke('approval:answer', { id, ok }),
  onState: (fn: (s: any) => void) => on('state', fn),
  onLog: (fn: (l: string) => void) => on('log', fn),
  onApproval: (fn: (a: any) => void) => on('approval', fn),
});
