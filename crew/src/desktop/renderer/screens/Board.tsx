// The same work as a list of cards, for people who prefer that, and for keyboards and screen readers.
import { useState } from 'react';
import type { Task, TaskState } from '../../../core/protocol.js';
import type { TeamView } from '../../api.js';
import { crew } from '../bridge.js';
import { attempt, set, useStore } from '../store.js';
import { canSteer, colorOf, Do, doing, Field, Modal, nameOf, Provider, shownTasks, STATE_TEXT, Swatch, workerOf } from '../ui.js';

const COLUMNS: { title: string; states: TaskState[] }[] = [
  { title: 'To do', states: ['waiting', 'ready'] },
  { title: 'In progress', states: ['offered', 'running', 'split', 'done'] },
  { title: 'Merged', states: ['merged'] },
  { title: 'Needs attention', states: ['failed', 'cancelled'] },
];

export function Board({ view }: { view: TeamView }) {
  const tasks = shownTasks(view.state.tasks);
  const [adding, setAdding] = useState(false);
  const live = ['idle', 'running', 'paused', 'finished'].includes(view.state.phase);
  const cols = COLUMNS.filter((c, i) => i < 3 || tasks.some((t) => c.states.includes(t.state)));
  return (
    <div className="board">
      {cols.map((c) => {
        const list = tasks.filter((t) => c.states.includes(t.state));
        return (
          <section key={c.title} aria-label={c.title}>
            <h2>
              {c.title} <small>{list.length}</small>
            </h2>
            {list.map((t) => (
              <Card key={t.id} t={t} view={view} />
            ))}
            {!list.length && <p className="none">{tasks.length ? 'Nothing here.' : c.title === 'To do' ? 'Tasks appear here when a plan starts. You can also add one yourself.' : ''}</p>}
            {c.title === 'To do' && live && canSteer(view) && (
              <button className="btn" onClick={() => setAdding(true)}>
                Add a task
              </button>
            )}
          </section>
        );
      })}
      {adding && <AddTask view={view} close={() => setAdding(false)} />}
    </div>
  );
}

function Card({ t, view }: { t: Task; view: TeamView }) {
  const last = useStore((s) => (t.worker ? s.last[t.worker] : undefined));
  const w = workerOf(view, t.worker);
  const waits = t.dependsOn.map((d) => view.state.tasks.find((x) => x.id === d)).filter((x) => x && x.state !== 'merged');
  return (
    <button className={`paper card ${t.state}`} onClick={() => set({ selection: { kind: 'task', id: t.id } })}>
      <b>{t.title}</b>
      {t.assignee && (
        <span className="who">
          <Swatch color={colorOf(view, t.assignee)} /> {nameOf(view, t.assignee)}
          {w && `, ${w.name}`} {t.provider && <Provider id={t.provider} />}
        </span>
      )}
      <small className="cut">
        {t.state === 'waiting' && waits.length
          ? `Waits for ${waits.map((x) => x!.title).join(', ')}`
          : t.state === 'running'
            ? doing(last, STATE_TEXT.running)
            : t.state === 'merged'
              ? (t.summary ?? '').replace(/[#*`]/g, '').split('\n').find((l) => l.trim()) || STATE_TEXT.merged
              : t.state === 'failed'
                ? t.error
                : `${STATE_TEXT[t.state]}${t.repair ? ', repairs a conflict' : t.from ? ', continues saved work' : ''}`}
      </small>
    </button>
  );
}

/** A task without the Captain: for anybody who is free, or for one laptop or worker. */
export function AddTask({ view, worker, close }: { view: TeamView; worker?: string; close: () => void }) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [owns, setOwns] = useState('');
  const [who, setWho] = useState(worker ? `w ${worker}` : '');
  const add = async () => {
    const id = who.slice(2);
    await crew.command({ do: 'add-task', task: { title: title.trim(), prompt: prompt.trim(), owns: owns.split(/[,\n]/).map((x) => x.trim()).filter(Boolean) }, ...(who.startsWith('w') ? { worker: id } : who ? { member: id } : {}) });
    close();
  };
  const ready = title.trim() && prompt.trim() && owns.trim();
  return (
    <Modal
      title="Add a task"
      onClose={close}
      foot={
        <Do className="btn main" run={add} disabled={!ready}>
          Add task
        </Do>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), ready && void attempt(add))}>
        <Field label="Title">
          <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="What should the worker do?">
          <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
        <Field label="Files it may change" hint="Paths or patterns, separated by commas. For example app/help.tsx, docs/**">
          <input value={owns} spellCheck={false} onChange={(e) => setOwns(e.target.value)} />
        </Field>
        <Field label="Who does it?" hint={who ? 'It waits until this one is free.' : 'The next free worker that suits it.'}>
          <select value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">Anybody</option>
            {view.state.members
              .filter((m) => m.online && m.workers.length)
              .map((m) => (
                <optgroup key={m.id} label={`${m.name}'s laptop`}>
                  <option value={`m ${m.id}`}>Any worker of {m.name}</option>
                  {m.workers.map((w) => (
                    <option key={w.id} value={`w ${w.id}`}>
                      {w.name}
                      {w.role ? `, ${w.role}` : ''}
                    </option>
                  ))}
                </optgroup>
              ))}
          </select>
        </Field>
      </form>
    </Modal>
  );
}
