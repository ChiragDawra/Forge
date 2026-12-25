// What is behind the window: the app on this laptop, or on the phone page the connection to the
// team. In a plain browser there is neither, so the scripted team stands in.
import type { CrewBridge } from '../api.js';
import { Demo } from './demo.js';

const real = (window as { crew?: CrewBridge & { web?: boolean } }).crew;

/** The page a phone opens (src/web). It has no laptop of its own. */
export const onPhone = !!real?.web;
export const inApp = !!real && !onPhone;
/** How texts name the laptop whose settings are on the screen. */
export const HERE = onPhone ? 'your laptop' : 'this laptop';
const demo = new Demo();
let showingDemo = !real;
const listeners = new Set<Parameters<CrewBridge['on']>[0]>();

real?.on((e) => {
  if (!showingDemo || (inApp && e.type === 'boot')) for (const l of listeners) l(e);
});
demo.on((e) => {
  if (showingDemo && !(inApp && e.type === 'boot')) for (const l of listeners) l(e);
});

/** This laptop's own settings stay real while the demo is on the table. */
const OWN: (keyof CrewBridge)[] = ['boot', 'detect', 'saveProfile', 'setPhone', 'skills', 'saveSkill', 'removeSkill', 'openLink'];

/** Everything goes to the real app, except while the demo is on the table. */
export const crew = new Proxy({} as CrewBridge, {
  get(_t, name: keyof CrewBridge) {
    if (name === 'on')
      return (fn: Parameters<CrewBridge['on']>[0]) => {
        listeners.add(fn);
        return () => void listeners.delete(fn);
      };
    const target = !real || (showingDemo && !(inApp && OWN.includes(name))) ? demo : real;
    return (target[name] as (...a: unknown[]) => unknown).bind(target);
  },
});

export function startDemo(): void {
  showingDemo = true;
  demo.start();
}

export const demoSize = () => demo.size.id;
export const resizeDemo = (id: string) => demo.resize(id);

export function stopDemo(): void {
  demo.stop();
  showingDemo = !real;
}
