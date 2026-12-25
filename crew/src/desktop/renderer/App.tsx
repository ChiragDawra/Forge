import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isDark, start, useStore } from './store.js';
import { Setup } from './screens/Setup.js';
import { Start } from './screens/Start.js';
import { Table } from './screens/Table.js';
import { Toolbox } from './screens/Toolbox.js';
import { SimCanvas } from './sim/SimCanvas.js';

/** The team runs outside this window, so a mistake in here must never look like the end of it. */
export class Net extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="setup">
        <div className="paper">
          <h1>This window has a problem</h1>
          <p>Your team and its work go on. Load the window again to get back to them.</p>
          <p className="note">{this.state.error.message}</p>
          <button className="btn main" onClick={() => location.reload()}>
            Load the window again
          </button>
        </div>
      </main>
    );
  }
}

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };

/** `first` replaces the first screen: a phone signs in where a laptop creates and joins teams. */
export function App({ first }: { first?: ReactNode }) {
  const screen = useStore((s) => s.screen);
  const boot = useStore((s) => s.boot);
  const theme = useStore((s) => s.theme);
  const toast = useStore((s) => s.toast);
  const toasts = useRef<HTMLDivElement>(null);
  // An open dialog covers everything except what was put on top after it.
  useLayoutEffect(() => {
    const el = toasts.current;
    if (!toast || !el?.showPopover) return;
    el.popover = 'manual';
    el.showPopover();
    return () => el.hidePopover();
  }, [toast]);
  const toolbox = useStore((s) => s.toolbox);
  const [, again] = useState(0);

  useEffect(() => void start(), []);
  useEffect(() => {
    const m = matchMedia('(prefers-color-scheme: dark)');
    const fn = () => again((n) => n + 1);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
  });

  return (
    <div className="app" data-choice={theme}>
      {screen === 'team' ? (
        <Table />
      ) : (
        <>
          <SimCanvas inset={NONE} still />
          {first ? (
            first
          ) : !boot ? (
            <p className="loading" role="status">
              Looking for AI tools on this laptop…
            </p>
          ) : screen === 'start' ? (
            <Start boot={boot} />
          ) : (
            <Setup key={screen} mode={screen} boot={boot} />
          )}
        </>
      )}
      {toolbox && boot && <Toolbox boot={boot} tab={toolbox} />}
      <div className="toasts" role="status" aria-live="polite" ref={toasts}>
        {toast && <p className={toast.bad ? 'toast bad' : 'toast'}>{toast.text}</p>}
      </div>
    </div>
  );
}
