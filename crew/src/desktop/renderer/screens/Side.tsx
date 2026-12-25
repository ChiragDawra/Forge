// The right panel: the selected thing, or the team when nothing is selected.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MemberInfo, Task, WorkerSpec } from '../../../core/protocol.js';
import { PROVIDER_NAMES } from '../../../core/providers.js';
import type { TeamView } from '../../api.js';
import { crew } from '../bridge.js';
import { attempt, isPhone, set, useRoom, useStore } from '../store.js';
import { AddTask } from './Board.js';
import { canSteer, CaptainPick, clock, colorOf, Do, doing, effortName, Md, nameOf, online, plural, Provider, short, STATE_TEXT, Swatch, VERB, workerOf } from '../ui.js';

export function Side({ view }: { view: TeamView }) {
  const sel = useStore((s) => s.selection);
  const phone = useRoom() === 'phone';
  const { state } = view;
  const member = sel?.kind === 'member' ? state.members.find((m) => m.id === sel.id) : undefined;
  const worker = sel?.kind === 'worker' ? workerOf(view, sel.id) : undefined;
  const task = sel?.kind === 'task' ? state.tasks.find((t) => t.id === sel.id) : undefined;
  const captain = sel?.kind === 'captain';
  const one = member || worker || task || captain;

  useEffect(() => {
    const fn = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('dialog[open]') && set({ selection: null });
    addEventListener('keydown', fn);
    return () => removeEventListener('keydown', fn);
  }, []);

  return (
    <section className="paper side" aria-label="Details">
      {one && (
        <button className="btn quiet small back" onClick={() => set({ selection: null })}>
          {phone ? 'Back' : 'Back to the team'}
        </button>
      )}
      {member ? <Member view={view} m={member} /> : worker ? <Worker view={view} w={worker} /> : task ? <TaskInfo view={view} t={task} /> : captain ? <Captain view={view} /> : <Team view={view} />}
    </section>
  );
}

const Select = ({ kind, id, children }: { kind: 'member' | 'worker' | 'task'; id: string; children: ReactNode }) => (
  <button className="rowbtn" onClick={() => set({ selection: { kind, id } })}>
    {children}
  </button>
);

/* ------------------------------------------------------------------ team */

function Team({ view }: { view: TeamView }) {
  const [tab, setTab] = useState<'team' | 'messages' | 'brief' | 'log'>('team');
  const log = useStore((s) => s.log);
  const { state } = view;
  const c = state.captain;
  return (
    <>
      <div className="tabs" role="tablist" aria-label="Team details">
        {(['team', 'messages', 'brief', 'log'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {{ team: 'Team', messages: 'Messages', brief: 'Brief', log: 'Log' }[t]}
          </button>
        ))}
      </div>
      {tab === 'team' && (
        <div className="scroll">
          <button className="rowbtn captain" onClick={() => set({ selection: { kind: 'captain' } })}>
            <span className="cap" aria-hidden />
            <span className="grow">
              <b>Captain</b>
              <small>{c ? `${nameOf(view, c.member)}'s ${PROVIDER_NAMES[c.provider]}${c.model ? `, ${c.model}` : ''}${c.effort ? `, ${effortName(c.effort)} effort` : ''}` : 'No AI tool in the team yet'}</small>
            </span>
          </button>
          {state.members.map((m) => (
            <div key={m.id} className="laptoprow">
              <Select kind="member" id={m.id}>
                <Swatch color={colorOf(view, m.id)} />
                <span className="grow">
                  <b>
                    {m.name}
                    {m.id === view.me && ' (you)'}
                  </b>
                  <small>{[m.id === state.hub ? 'Main laptop' : '', m.online ? '' : online(m), m.id === state.owner && m.id !== state.hub ? 'Owner' : ''].filter(Boolean).join(', ') || plural(m.workers.length, 'worker')}</small>
                </span>
              </Select>
              {m.online && m.workers.map((w) => <WorkerRow key={w.id} view={view} w={w} m={m} />)}
            </div>
          ))}
          {state.members.length === 1 && !view.solo && <p className="note">You can start alone. Teammates can join while work is running.</p>}
        </div>
      )}
      {tab === 'messages' && <Messages view={view} />}
      {tab === 'brief' && (
        <div className="scroll">
          <p className="note">Every worker on every laptop starts with this text. It is how different AI tools share one context.</p>
          <Md text={view.brief || 'Empty until the first plan starts.'} />
        </div>
      )}
      {tab === 'log' && <Lines items={log.map((l) => ({ at: l.at, text: l.text }))} empty="Nothing happened yet." />}
    </>
  );
}

function WorkerRow({ view, w, m }: { view: TeamView; w: WorkerSpec; m: MemberInfo }) {
  const last = useStore((s) => s.last[w.id]);
  const task = view.state.tasks.find((t) => t.worker === w.id && (t.state === 'running' || t.state === 'offered'));
  const rest = view.state.rests.find((r) => r.member === m.id && r.provider === w.provider && r.until > Date.now());
  const now = task?.state === 'offered' ? 'Waits for approval' : task ? doing(last, task.title) : rest ? `Rests until ${clock(rest.until)}` : 'Free';
  return (
    <Select kind="worker" id={w.id}>
      <span className="grow">
        <span className="who">
          {w.name} <Provider id={w.provider} />
        </span>
        <small className="cut">{now}</small>
      </span>
    </Select>
  );
}

function Lines({ items, empty }: { items: { at: number; text: string; verb?: string }[]; empty: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [items.length, items[items.length - 1]?.at]);
  return (
    <div className="scroll lines" ref={ref} tabIndex={0} onScroll={(e) => (stick.current = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 30)}>
      {!items.length && <p className="note">{empty}</p>}
      {items.map((l, i) => (
        <p key={i}>
          <time>{clock(l.at)}</time>
          <span>
            {l.verb && <b>{l.verb} </b>}
            {l.text}
          </span>
        </p>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ messages */

function Messages({ view, only }: { view: TeamView; only?: string }) {
  const [to, setTo] = useState(only ?? 'all');
  const [text, setText] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const list = view.history.filter((m) => !only || m.to.toLowerCase() === only.toLowerCase() || m.from.name.toLowerCase() === only.toLowerCase());
  useEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [list.length]);
  const send = async () => {
    await crew.say(to, text.trim());
    setText('');
  };
  const people = view.state.members;
  return (
    <>
      <div className="scroll msgs">
        {!list.length && <p className="note">{only ? 'No messages yet.' : 'Workers write here when they decide something, or ask each other or you.'}</p>}
        {list.map((m) => (
          <div key={m.id} className={`msg ${m.kind}`} style={{ '--who': colorOf(view, m.from.member) } as React.CSSProperties}>
            <small>
              <b>{m.from.role === 'captain' ? 'Captain' : m.from.name}</b> to {m.to === 'all' ? 'everybody' : m.to === 'human' ? 'a person' : m.to}
              {m.kind === 'ask' ? ', a question' : m.kind === 'answer' ? ', an answer' : ''} <time>{clock(m.at)}</time>
            </small>
            <p>{m.text}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form className="say" onSubmit={(e) => (e.preventDefault(), text.trim() && void attempt(send))}>
        {!only && (
          <select aria-label="To" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="all">Everybody</option>
            <option value="captain">Captain</option>
            {people.map((m) => (
              <optgroup key={m.id} label={m.name}>
                {m.id !== view.me && <option value={m.name}>{m.name}</option>}
                {m.workers.map((w) => (
                  <option key={w.id} value={w.name}>
                    {w.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        <span className="join">
          <input aria-label="Message" placeholder={only ? `Write to ${only === 'captain' ? 'the Captain' : only}` : 'Write a message'} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn" disabled={!text.trim()}>
            Send
          </button>
        </span>
      </form>
    </>
  );
}

/* ------------------------------------------------------------------ one laptop */

const SYSTEM: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

function Member({ view, m }: { view: TeamView; m: MemberInfo }) {
  const { state } = view;
  const focus = useStore((s) => s.focus);
  const mine = m.id === view.me;
  const tasks = state.tasks.filter((t) => t.assignee === m.id && ['running', 'offered', 'done'].includes(t.state));
  return (
    <div className="scroll">
      <h2>
        <Swatch color={colorOf(view, m.id)} /> {m.name}'s laptop
      </h2>
      <p className="sub">{[online(m), SYSTEM[m.platform ?? ''], m.id === state.hub ? 'main laptop' : '', m.id === state.owner ? 'team owner' : ''].filter(Boolean).join(', ')}</p>
      {state.members.length > 1 && (
        <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => set({ tab: 'table', focus: focus === m.id ? null : m.id, ...(isPhone() ? { selection: null } : {}) })}>
          {focus === m.id ? 'Show everybody' : 'Look closer'}
        </button>
      )}

      <h3>AI tools</h3>
      <ul className="tools">
        {m.providers.map((p) => {
          const u = m.usage[p.id];
          const rest = state.rests.find((r) => r.member === m.id && r.provider === p.id && r.until > Date.now());
          return (
            <li key={p.id}>
              <Provider id={p.id} model={p.model} />
              <small>{rest ? `rests until ${clock(rest.until)}` : u ? `${short(u.input + u.output)} tokens today` : 'not used today'}</small>
            </li>
          );
        })}
        {!m.providers.length && <li className="dim">None. This laptop watches and steers.</li>}
      </ul>

      <h3>Workers</h3>
      {m.workers.map((w) => (
        <WorkerRow key={w.id} view={view} w={w} m={m} />
      ))}
      {mine && (
        <button className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => set({ toolbox: 'workers', editWorker: 'new' })}>
          New worker
        </button>
      )}
      <small className="sub">
        Up to {m.maxWorkers} at the same time.{m.maxWorkers > m.workers.length ? ' The Captain can add workers while there is room.' : ''}
      </small>

      {tasks.length > 0 && (
        <>
          <h3>Working on</h3>
          {tasks.map((t) => (
            <Select key={t.id} kind="task" id={t.id}>
              <span className="grow">{t.title}</span>
            </Select>
          ))}
        </>
      )}
      {(m.connectors.length > 0 || m.skills.length > 0) && (
        <>
          <h3>Extras</h3>
          {m.connectors.length > 0 && <p className="sub">Connectors: {m.connectors.join(', ')}</p>}
          {m.skills.length > 0 && <p className="sub">Skills: {m.skills.join(', ')}</p>}
        </>
      )}
      <div className="row">
        {mine && (
          <button className="btn" onClick={() => set({ toolbox: 'laptop' })}>
            Settings
          </button>
        )}
        {canSteer(view) && m.online && m.id !== state.hub && (
          <Do run={() => crew.command({ do: 'handover', to: m.id })} title="It keeps the plan and merges the work from now on.">
            Make it the main laptop
          </Do>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ one worker */

function Worker({ view, w }: { view: TeamView; w: WorkerSpec }) {
  const m = view.state.members.find((x) => x.workers.includes(w))!;
  const recent = useStore((s) => s.recent[w.id]) ?? [];
  const task = view.state.tasks.find((t) => t.worker === w.id && ['running', 'offered', 'done'].includes(t.state));
  const [tab, setTab] = useState<'live' | 'messages'>('live');
  const [giving, setGiving] = useState(false);
  const may = m.id === view.me || canSteer(view);
  // A worker the Captain added is gone after the goal, so there is nothing to change.
  const mine = m.id === view.me && !w.auto && !view.practice;
  return (
    <>
      <h2>
        <Swatch color={colorOf(view, m.id)} /> {w.name}
      </h2>
      <p className="sub">
        <Provider id={w.provider} model={w.model} />
        {w.effort ? `, ${effortName(w.effort)} effort` : ''} on {m.name}'s laptop{w.role ? `, ${w.role}` : ''}
        {w.auto && ', added by the Captain'}
      </p>
      <div className="row wrap">
        {canSteer(view) && m.online && ['idle', 'running', 'paused', 'finished'].includes(view.state.phase) && (
          <button className="btn small" onClick={() => setGiving(true)}>
            Give it a task
          </button>
        )}
        {mine && (
          <button className="btn small" onClick={() => set({ toolbox: 'workers', editWorker: w.id.split(':')[1] })}>
            Change it
          </button>
        )}
      </div>
      {giving && <AddTask view={view} worker={w.id} close={() => setGiving(false)} />}
      {task ? (
        <div className="now">
          <Select kind="task" id={task.id}>
            <span className="grow">
              <b>{task.title}</b>
              <small>
                {STATE_TEXT[task.state]}
                {task.repair ? ', repairs a conflict' : task.from ? ', continues saved work' : ''}
              </small>
            </span>
          </Select>
          {task.state === 'running' && may && (
            <Do className="btn small" run={() => (m.id === view.me ? crew.stopTask(task.id) : crew.command({ do: 'cancel', taskId: task.id }))} title={m.id === view.me ? 'Its progress is saved, and another worker can continue.' : 'Cancels the task.'}>
              {m.id === view.me ? 'Stop' : 'Cancel task'}
            </Do>
          )}
        </div>
      ) : (
        <p className="note">Free. It takes the next task that suits it.</p>
      )}
      <div className="tabs" role="tablist" aria-label="Worker details">
        {(['live', 'messages'] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'live' ? 'Live' : 'Messages'}
          </button>
        ))}
      </div>
      {tab === 'live' ? <Lines items={recent.map((a) => ({ at: a.at, text: a.text, verb: VERB[a.kind] }))} empty="Nothing yet." /> : <Messages key={w.name} view={view} only={w.name} />}
    </>
  );
}

/* ------------------------------------------------------------------ one task */

function TaskInfo({ view, t }: { view: TeamView; t: Task }) {
  const { state } = view;
  const steer = canSteer(view);
  const w = workerOf(view, t.worker);
  const over = ['merged', 'cancelled'].includes(t.state);
  const parts = state.tasks.filter((x) => x.parent === t.id);
  return (
    <div className="scroll">
      <h2>{t.title}</h2>
      <p className="sub">
        <span className={`state ${t.state}`}>{STATE_TEXT[t.state]}</span>
        {t.repair && ' Repairs a conflict.'}
      </p>
      {t.assignee && (
        <p className="sub">
          <Swatch color={colorOf(view, t.assignee)} /> {nameOf(view, t.assignee)}
          {w ? `, ${w.name}` : ''} {t.provider && <Provider id={t.provider} model={t.model} />}
        </p>
      )}
      {t.error && t.state !== 'merged' && <p className="note bad">{t.error}</p>}
      {t.summary && (
        <>
          <h3>Result</h3>
          <Md text={t.summary} />
        </>
      )}
      <h3>Instructions</h3>
      <p className="pre">{t.prompt}</p>
      <h3>Files it may change</h3>
      <p>
        {t.owns.map((o) => (
          <code key={o} className="file">
            {o}
          </code>
        ))}
      </p>
      {t.dependsOn.length > 0 && (
        <>
          <h3>Waits for</h3>
          {t.dependsOn.map((d) => {
            const x = state.tasks.find((y) => y.id === d);
            return x ? (
              <Select key={d} kind="task" id={d}>
                <span className="grow">
                  {x.title}
                  <small>{STATE_TEXT[x.state]}</small>
                </span>
              </Select>
            ) : null;
          })}
        </>
      )}
      {parts.length > 0 && (
        <>
          <h3>Parts</h3>
          {parts.map((p) => (
            <Select key={p.id} kind="task" id={p.id}>
              <span className="grow">
                {p.title}
                <small>{STATE_TEXT[p.state]}</small>
              </span>
            </Select>
          ))}
        </>
      )}
      <p className="sub">
        Branch <code>{t.branch}</code>
        {t.tokens ? `, ${short(t.tokens)} tokens` : ''}
        {t.attempts > 1 ? `, ${t.attempts} tries` : ''}
      </p>
      {steer && (
        <div className="row wrap">
          {!over && !['done', 'split', 'failed'].includes(t.state) && (
            <select aria-label="Move to another laptop" value="" onChange={(e) => e.target.value && void attempt(() => crew.command({ do: 'assign', taskId: t.id, member: e.target.value }), 'Moved.')}>
              <option value="">Move to…</option>
              {state.members
                .filter((m) => m.online && m.id !== t.assignee)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}'s laptop
                  </option>
                ))}
            </select>
          )}
          {['failed', 'cancelled'].includes(t.state) && <Do run={() => crew.command({ do: 'retry', taskId: t.id })}>Try again</Do>}
          {!over && <Do run={() => crew.command({ do: 'cancel', taskId: t.id })}>Cancel task</Do>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ the Captain */

function Captain({ view }: { view: TeamView }) {
  const { state } = view;
  const recent = useStore((s) => s.recent.Captain) ?? [];
  const steer = canSteer(view);
  return (
    <>
      <h2>
        <span className="cap" aria-hidden /> Captain
      </h2>
      <p className="sub">One model that turns the goal into a plan, answers questions about it, and rewrites a task that keeps failing. Handing out and merging work needs no model.</p>
      <h3>Who leads</h3>
      <CaptainPick view={view} disabled={!steer || state.phase === 'planning'} onPick={(captain) => void attempt(() => crew.command({ do: 'captain', captain }))} />
      {!steer && <small className="sub">Only {nameOf(view, state.owner)} can change it.</small>}
      <p className="sub">
        {state.captainCalls} of {state.captainBudget} calls used for this goal. If this tool reaches its limit, the next best one on the team leads.
      </p>
      {recent.length > 0 && <h3>Live</h3>}
      <div className="split">
        {recent.length > 0 && <Lines items={recent.map((a) => ({ at: a.at, text: a.text, verb: VERB[a.kind] }))} empty="" />}
        <Messages view={view} only="captain" />
      </div>
    </>
  );
}
