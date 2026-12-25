// Small shared pieces of the window.
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Activity, CaptainRef, MemberInfo, ProviderId, Task, TaskState } from '../../core/protocol.js';
import { effortsFor, PROVIDER_NAMES } from '../../core/providers.js';
import type { TeamView } from '../api.js';
import { attempt, toast } from './store.js';
import { PROVIDER_COLORS } from './sim/render.js';
import { memberColors } from './sim/world.js';

export const STATE_TEXT: Record<TaskState, string> = {
  waiting: 'Waits for other tasks', ready: 'Ready to start', offered: 'Waits for approval', running: 'In progress', split: 'Divided into parts', done: 'Being merged', merged: 'Merged', failed: 'Failed', cancelled: 'Cancelled',
};

export const VERB: Record<Activity['kind'], string> = { start: 'Starts', think: 'Thinks', read: 'Reads', edit: 'Edits', run: 'Runs', search: 'Searches', message: 'Writes', tool: 'Uses', say: 'Says', end: 'Ends' };
/** What a worker does right now, in one line. */
export const doing = (a: Activity | undefined, or: string) => (!a || a.kind === 'end' || a.kind === 'start' || !a.text ? or : ['think', 'say'].includes(a.kind) ? a.text : `${VERB[a.kind]} ${a.text}`);

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const short = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const nameOf = (v: TeamView, id?: string) => v.state.members.find((m) => m.id === id)?.name ?? 'Nobody';
export const colorOf = (v: TeamView, id?: string) => memberColors(v.state.members).get(id ?? '') ?? 'var(--line)';
export const workerOf = (v: TeamView, id?: string) => v.state.members.flatMap((m) => m.workers).find((w) => w.id === id);
/** May this person steer the team? */
export const canSteer = (v: TeamView) => v.me === v.state.owner || v.me === v.state.hub;
export const shownTasks = (tasks: Task[]) => tasks.filter((t) => !tasks.some((p) => p.parent === t.id));

export function Swatch({ color }: { color: string }) {
  return <span className="swatch" style={{ background: color }} aria-hidden />;
}

export function Provider({ id, model }: { id: ProviderId; model?: string }) {
  return (
    <span className="provider">
      <i style={{ background: PROVIDER_COLORS[id] }} aria-hidden />
      {PROVIDER_NAMES[id]}
      {model && <small> {model}</small>}
    </span>
  );
}

export function online(m: MemberInfo): string {
  return m.online ? 'Online' : m.awaySince ? 'Connection lost' : 'Offline';
}

export function Modal({ title, onClose, children, wide, tall, foot }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; tall?: boolean; foot?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current!;
    // Without a field to type in, the title gets the focus, not the button that closes everything.
    const field = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    if (!el.open) el.showModal();
    (field ?? el.querySelector('h2'))?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal${wide ? ' wide' : ''}${tall ? ' tall' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="modalbody">
        <header>
          <h2 tabIndex={-1}>{title}</h2>
          <button className="btn quiet" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="scroll">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </dialog>
  );
}

/** A button that shows it is working and cannot be pressed twice. */
export function Do({ run, children, className = 'btn', done, disabled, title }: { run: () => Promise<unknown>; children: ReactNode; className?: string; done?: string; disabled?: boolean; title?: string }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  return (
    <button
      type="button"
      className={className}
      disabled={busy || disabled}
      aria-busy={busy}
      title={title}
      onClick={async () => {
        setBusy(true);
        await attempt(run, done);
        if (alive.current) setBusy(false);
      }}
    >
      {children}
      {busy && <span className="spin" aria-hidden />}
    </button>
  );
}

export function Copy({ text, children = 'Copy', className = 'btn small' }: { text: string; children?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          toast('Copying did not work. Select the text and copy it yourself.', true);
        }
      }}
    >
      {done ? 'Copied' : children}
    </button>
  );
}

/** Enough Markdown for contracts and notes. Builds elements, never HTML from text. */
export function Md({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((p, i) => (p.startsWith('`') && p.length > 2 ? <code key={i}>{p.slice(1, -1)}</code> : p.startsWith('**') && p.length > 4 ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));
  const out: ReactNode[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith('```')) {
      const code: string[] = [];
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
      out.push(<pre key={i}>{code.join('\n')}</pre>);
    } else if (/^#{1,6} /.test(l)) out.push(l.startsWith('# ') ? <h3 key={i}>{inline(l.slice(2))}</h3> : <h4 key={i}>{inline(l.replace(/^#+ /, ''))}</h4>);
    else if (/^\s*([-*]|\d+\.) /.test(l)) {
      const deep = /^\s{2,}/.test(l);
      out.push(
        <p key={i} className={`li${deep ? ' deep' : ''}`}>
          {inline(l.replace(/^\s*([-*]|\d+\.) /, ''))}
        </p>,
      );
    } else if (l.trim()) out.push(<p key={i}>{inline(l)}</p>);
  }
  return <div className="md">{out}</div>;
}

/** One of a few words, as buttons. Works like radio buttons with the keyboard. */
export function Chips({ label, value, options, onPick }: { label: string; value: string; options: { id: string; text: string; title?: string }[]; onPick: (id: string) => void }) {
  const name = useId();
  return (
    <fieldset className="chips">
      <legend>{label}</legend>
      {options.map((o) => (
        <label key={o.id} title={o.title}>
          <input type="radio" name={name} checked={value === o.id} onChange={() => onPick(o.id)} />
          <span>{o.text}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A model from the list the tool gave, or a name typed in. */
export function ModelPick({ label, models, value, usual, onPick }: { label: string; models?: string[]; value?: string; usual?: string; onPick: (m?: string) => void }) {
  const [typing, setTyping] = useState(false);
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  const none = usual ? `Usual: ${usual}` : 'Its own default';
  if (!models?.length || typing)
    return <input aria-label={label} autoFocus={typing} spellCheck={false} placeholder={none} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => (setTyping(false), v.trim() !== (value ?? '') && onPick(v.trim() || undefined))} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), e.currentTarget.blur())} />;
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => (e.target.value === '\n' ? setTyping(true) : onPick(e.target.value || undefined))}>
      <option value="">{none}</option>
      {[...new Set([...(value ? [value] : []), ...models])].map((m) => (
        <option key={m}>{m}</option>
      ))}
      <option value={'\n'}>Type another name…</option>
    </select>
  );
}

const EFFORT_NAMES: Record<string, string> = { xhigh: 'extra high' };
export const effortName = (e: string) => EFFORT_NAMES[e] ?? e;

/** How hard it thinks. Only the levels this model has. */
export function EffortPick({ levels, value, onPick, none }: { levels: string[]; value?: string; onPick: (e?: string) => void; none: string }) {
  if (!levels.length) return <p className="sub">{none}</p>;
  return (
    <div className="effort">
      <Chips label="Effort" value={value ?? ''} onPick={(e) => onPick(e || undefined)} options={[{ id: '', text: 'usual' }, ...levels.map((l) => ({ id: l, text: effortName(l) }))]} />
      <small>More effort means better answers to hard tasks, but more waiting and more tokens.</small>
    </div>
  );
}

/** Choose who leads: laptop, tool, model and effort. */
export function CaptainPick({ view, disabled, onPick }: { view: TeamView; disabled?: boolean; onPick: (c: CaptainRef) => void }) {
  const { members, captain, rests } = view.state;
  const all = members.flatMap((m) => m.providers.map((p) => ({ m, p })));
  const now = all.find(({ m, p }) => m.id === captain?.member && p.id === captain?.provider);
  const models = [...new Set([...(captain?.model ? [captain.model] : []), ...(now?.p.models ?? [])])];
  const levels = effortsFor(now?.p, captain?.model ?? now?.p.model);
  return (
    <span className="pick">
      <select
        aria-label="Captain"
        disabled={disabled || !all.length}
        value={captain ? `${captain.member}/${captain.provider}` : ''}
        onChange={(e) => {
          const [member, provider] = e.target.value.split('/');
          onPick({ member, provider: provider as ProviderId, model: all.find(({ m, p }) => m.id === member && p.id === provider)?.p.model });
        }}
      >
        {!captain && <option value="">No AI tool yet</option>}
        {all.map(({ m, p }) => {
          const rest = rests.find((r) => r.member === m.id && r.provider === p.id && r.until > Date.now());
          return (
            <option key={`${m.id}/${p.id}`} value={`${m.id}/${p.id}`} disabled={!m.online}>
              {m.name}: {PROVIDER_NAMES[p.id]}
              {!m.online ? ' (offline)' : rest ? ` (rests until ${clock(rest.until)})` : ''}
            </option>
          );
        })}
      </select>
      {models.length > 0 && (
        <select aria-label="Model of the Captain" disabled={disabled} value={captain?.model ?? ''} onChange={(e) => onPick({ member: captain!.member, provider: captain!.provider, model: e.target.value || undefined })}>
          <option value="">Its usual model</option>
          {models.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      )}
      {captain && levels.length > 0 && (
        <select aria-label="Effort of the Captain" disabled={disabled} value={captain.effort && levels.includes(captain.effort) ? captain.effort : ''} onChange={(e) => onPick({ ...captain, effort: e.target.value || undefined })}>
          <option value="">Usual effort</option>
          {levels.map((l) => (
            <option key={l} value={l}>
              {effortName(l)} effort
            </option>
          ))}
        </select>
      )}
    </span>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error ? <small className="bad">{error}</small> : hint && <small>{hint}</small>}
    </label>
  );
}
