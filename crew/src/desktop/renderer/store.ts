// One small store for the window. Events come in, components read slices of it.
import { useSyncExternalStore } from 'react';
import type { Activity, AppEvent, Ask, Boot, Message, TeamView } from '../api.js';
import { crew, startDemo, stopDemo } from './bridge.js';
import { World } from './sim/world.js';

export type Screen = 'start' | 'create' | 'join' | 'team';
export type Selection = { kind: 'member' | 'worker' | 'task'; id: string } | { kind: 'captain' } | null;

export interface Line {
  at: number;
  text: string;
}

export interface Store {
  boot: Boot | null;
  view: TeamView | null;
  asks: Ask[];
  screen: Screen;
  /** "team" is the side panel, which only a phone shows as a page of its own. */
  tab: 'table' | 'board' | 'team';
  selection: Selection;
  /** The table shows only this person's laptop, large. */
  focus: string | null;
  toolbox: false | 'laptop' | 'workers' | 'connectors' | 'skills' | 'phone';
  /** The worker open in the studio: its id, or "new". */
  editWorker: string | null;
  inviteOpen: boolean;
  /** An invite link that was opened outside the app. */
  invite: string;
  /** The person closed the plan to look around; a button brings it back. */
  planHidden: boolean;
  log: Line[];
  /** Newest activity per worker, and a short history of each. */
  last: Record<string, Activity>;
  recent: Record<string, Activity[]>;
  toast: { text: string; bad: boolean; n: number } | null;
  theme: 'system' | 'light' | 'dark';
}

const readTheme = (): Store['theme'] => {
  const t = localStorage.getItem('crew-theme');
  return t === 'light' || t === 'dark' ? t : 'system';
};

let state: Store = {
  boot: null, view: null, asks: [], screen: 'start', tab: 'table', selection: null, focus: null, toolbox: false, editWorker: null, inviteOpen: false, invite: '', planHidden: false, log: [], last: {}, recent: {}, toast: null, theme: readTheme(),
};
const subs = new Set<() => void>();

export const getStore = () => state;

export function set(patch: Partial<Store>): void {
  state = { ...state, ...patch };
  for (const s of subs) s();
}

export function useStore<T>(pick: (s: Store) => T): T {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => pick(state),
  );
}

/** How much room there is: a phone shows one thing at a time. The same numbers are in styles.css. */
const room = () => (innerWidth < 760 ? 'phone' : innerWidth < 1120 ? 'narrow' : 'wide');
export const isPhone = () => room() === 'phone';
export const useRoom = () =>
  useSyncExternalStore((fn) => {
    addEventListener('resize', fn);
    return () => removeEventListener('resize', fn);
  }, room);

/** What the table shows. It lives outside React and is drawn by SimCanvas. */
export const world = new World();

function onTeam(view: TeamView | null): void {
  const before = state.view;
  if (!view) {
    world.clear();
    return set({ view: null, screen: 'start', selection: null, focus: null, asks: [], log: [], last: {}, recent: {}, inviteOpen: false, tab: 'table', planHidden: false });
  }
  if (!before || before.code !== view.code) world.clear();
  world.update(view);
  if (before?.code === view.code && before.state.via === 'lan' && view.state.via === 'tunnel') toast('The team is online. The invite link works from anywhere now.');
  set({ view, screen: 'team', ...(view.state.plan && !before?.state.plan ? { planHidden: false } : {}) });
}

function onEvent(e: AppEvent): void {
  switch (e.type) {
    case 'boot':
      return set({ boot: e.boot });
    case 'team':
      return onTeam(e.view);
    case 'activity': {
      world.activity(e.member, e.worker, e.taskId, e.a);
      const key = e.worker === 'Captain' ? 'Captain' : e.worker;
      const list = state.recent[key] ?? [];
      return set({ last: { ...state.last, [key]: e.a }, recent: { ...state.recent, [key]: [...list, e.a].slice(-40) } });
    }
    case 'message':
      return world.message(e.m as Message, e.to);
    case 'log':
      return set({ log: [...state.log, { at: e.at, text: e.line }].slice(-200) });
    case 'asks':
      return set({ asks: e.asks });
    case 'invite':
      if (state.view) return toast('Leave this team first, then open the invite link again.', true);
      return set({ invite: e.link, screen: 'join' });
  }
}

let toastN = 0;
export function toast(text: string, bad = false): void {
  const n = ++toastN;
  set({ toast: { text, bad, n } });
  setTimeout(() => state.toast?.n === n && set({ toast: null }), bad ? 9000 : 4000);
}

/** Run something and show what went wrong, in the words the app uses. */
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (done) toast(done);
    return r;
  } catch (e) {
    toast((e as Error).message, true);
    return undefined;
  }
}

export function setTheme(theme: Store['theme']): void {
  if (theme === 'system') localStorage.removeItem('crew-theme');
  else localStorage.setItem('crew-theme', theme);
  set({ theme });
}

export const isDark = () => (state.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : state.theme === 'dark');

/** On the phone page the demo brings its own laptop with it. */
const bootAgain = () => void attempt(async () => set({ boot: await crew.boot() }));

export function watchDemo(): void {
  startDemo();
  bootAgain();
}

export async function leaveTeam(): Promise<void> {
  if (state.view?.demo) {
    stopDemo();
    onTeam(null);
    return bootAgain();
  }
  await attempt(() => crew.leave());
}

let started = false;
export async function start(): Promise<void> {
  if (started) return;
  started = true;
  crew.on(onEvent);
  await attempt(async () => {
    set({ boot: await crew.boot() });
    const { view, asks } = await crew.current();
    if (view) onTeam(view);
    set({ asks });
  });
}
