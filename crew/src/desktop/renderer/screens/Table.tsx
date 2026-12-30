// The main screen: the table, with the bars, the side panel and the question cards around it.
import { useEffect, useRef, useState } from 'react';
import { PROVIDER_NAMES } from '../../../core/providers.js';
import type { ProviderId } from '../../../core/protocol.js';
import type { Ask, TeamView } from '../../api.js';
import { crew, demoSize, resizeDemo } from '../bridge.js';
import { DEMO_SIZES } from '../demo.js';
import { attempt, leaveTeam, set, setTheme, toast, useRoom, useStore } from '../store.js';
import { SimCanvas } from '../sim/SimCanvas.js';
import { canSteer, CaptainPick, clock, colorOf, Copy, Do, Modal, nameOf, plural, Provider, shownTasks } from '../ui.js';
import { Board } from './Board.js';
import { GoOnline } from './Online.js';
import { PlanReview } from './PlanReview.js';
import { Side } from './Side.js';

export function Table() {
  const view = useStore((s) => s.view)!;
  const tab = useStore((s) => s.tab);
  const planHidden = useStore((s) => s.planHidden);
  const inviteOpen = useStore((s) => s.inviteOpen);
  // Question cards stand at the left, so the table moves over a little.
  const asks = useStore((s) => s.asks.length);
  const asked = asks > 0;
  const waiting = asks + openQuestions(view).length;
  useEffect(() => {
    document.title = waiting ? `(${waiting}) ${view.state.name}` : 'Forge Crew';
    return () => void (document.title = 'Forge Crew');
  }, [waiting, view.state.name]);
  const selected = useStore((s) => s.selection !== null);
  const room = useRoom();
  const phone = room === 'phone';
  const bar = useRef<HTMLDivElement>(null);
  const [low, setLow] = useState(120);

  useEffect(() => {
    const seen = new ResizeObserver(() => bar.current && setLow(innerHeight - bar.current.getBoundingClientRect().top + 16));
    seen.observe(bar.current!);
    return () => seen.disconnect();
  }, [room]);

  // A phone shows the side panel instead of the table, not next to it.
  const page = phone && (selected || tab === 'team') ? 'team' : tab === 'board' ? 'board' : 'table';
  const inset = phone ? { top: 62, right: 6, bottom: low, left: 6 } : { top: 72, right: room === 'narrow' ? 316 : 356, bottom: low, left: asked && room === 'wide' ? 330 : 12 };
  return (
    <main className="table">
      {page === 'table' ? <SimCanvas inset={inset} /> : page === 'board' ? <Board view={view} /> : null}
      <Top view={view} />
      {(!phone || page === 'team') && <Side view={view} />}
      {(!phone || page === 'table') && <Asks view={view} low={low} />}
      <div className="paper goalbar" ref={bar} hidden={phone && page !== 'table'}>
        <Goal view={view} />
      </div>
      {phone && <Pages view={view} page={page} />}
      {view.state.phase === 'review' && view.state.plan && !planHidden && <PlanReview view={view} />}
      {inviteOpen && <Invite view={view} />}
    </main>
  );
}

const PAGES = { table: 'Table', board: 'Board', team: 'Team' } as const;

/** The bar at the bottom of a phone. */
function Pages({ view, page }: { view: TeamView; page: keyof typeof PAGES }) {
  const asks = useStore((s) => s.asks.length) + openQuestions(view).length;
  return (
    <nav className="paper pages" aria-label="Pages">
      {(Object.keys(PAGES) as (keyof typeof PAGES)[]).map((p) => (
        <button key={p} aria-current={page === p ? 'page' : undefined} onClick={() => set({ tab: p, selection: null })}>
          {PAGES[p]}
          {p === 'table' && asks > 0 && page !== 'table' &&<span className="count">{plural(asks, 'question')}</span>}
        </button>
      ))}
    </nav>
  );
}

function Top({ view }: { view: TeamView }) {
  const tab = useStore((s) => s.tab);
  const room = useRoom();
  const phone = room === 'phone';
  const tight = room !== 'wide';
  const { state, status } = view;
  const steer = canSteer(view);
  const up = state.members.filter((m) => m.online).length;
  const [leaving, setLeaving] = useState(false);
  const [more, setMore] = useState(false);

  const size = view.demo && (
    <label className="size">
      <span className="stamp">Demo</span>
      <select aria-label="Size of the demo team" value={demoSize()} onChange={(e) => resizeDemo(e.target.value)}>
        {DEMO_SIZES.map((x) => (
          <option key={x.id} value={x.id}>
            {x.text}
          </option>
        ))}
      </select>
    </label>
  );
  const main = (
    <>
      {!view.solo && (
        <button className="btn" onClick={() => (setMore(false), set({ inviteOpen: true }))}>
          Invite
        </button>
      )}
      <button className="btn" onClick={() => (setMore(false), set({ toolbox: 'laptop' }))}>
        Toolbox
      </button>
    </>
  );
  const rest = (
    <>
      <ThemeButton />
      <button className="btn quiet" onClick={() => (setMore(false), view.demo ? void leaveTeam() : setLeaving(true))}>
        {view.remote ? 'Sign out' : 'Leave'}
      </button>
    </>
  );

  return (
    <header className="paper top">
      <h1 title={state.remote}>{state.name}</h1>
      {!phone && size}
      {view.practice && <span className="stamp">Practice</span>}
      <span className={`link ${status.link}`} title={status.text}>
        <i aria-hidden />
        {status.link !== 'online' ? status.text : view.solo ? (view.remote ? 'Connected' : 'On this laptop') : phone ? `${up} of ${state.members.length}` : `${up} of ${state.members.length} online`}
      </span>
      {!phone && (
        <div className="tabs" role="tablist" aria-label="View">
          {(['table', 'board'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={(tab === 'board') === (t === 'board')} onClick={() => set({ tab: t })}>
              {t === 'table' ? 'Table' : 'Board'}
            </button>
          ))}
        </div>
      )}
      <span className="grow" />
      {steer && state.phase === 'running' && <Do run={() => crew.command({ do: 'pause' })}>Pause</Do>}
      {!phone && main}
      {tight ? (
        <button className="btn" onClick={() => setMore(true)}>
          More
        </button>
      ) : (
        rest
      )}
      {more && tight && (
        <Modal title={state.name} onClose={() => setMore(false)}>
          <div className="stack">
            {phone && size}
            {phone && main}
            {rest}
          </div>
        </Modal>
      )}
      {leaving && (
        <Modal
          title={view.remote ? 'Sign out on this device?' : `Leave ${state.name}?`}
          onClose={() => setLeaving(false)}
          foot={
            <>
              <button className="btn" onClick={() => setLeaving(false)}>
                Stay
              </button>
              <Do className="btn main" run={leaveTeam}>
                {view.remote ? 'Sign out' : 'Leave'}
              </Do>
            </>
          }
        >
          <p>
            {view.remote ? 'Your laptop stays in the team and goes on working. To come back you need your password again.' : view.solo || state.members.length < 2
              ? 'Work in progress is saved. You can return from the first screen and go on.'
              : status.host
                ? 'Work in progress on this laptop is saved and goes to the others. The next laptop becomes the main one.'
                : 'Work in progress on this laptop is saved and goes to the others.'}
          </p>
        </Modal>
      )}
    </header>
  );
}

function ThemeButton() {
  const theme = useStore((s) => s.theme);
  const next = theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system';
  return (
    <button className="btn quiet" onClick={() => setTheme(next)} title="Colors: like the system, light, or dark">
      {theme === 'system' ? 'Auto colors' : theme === 'light' ? 'Light' : 'Dark'}
    </button>
  );
}

/* ------------------------------------------------------------------ goal, progress, result */

function Goal({ view }: { view: TeamView }) {
  const { state } = view;
  const [text, setText] = useState('');
  const [fresh, setFresh] = useState(false);
  const log = useStore((s) => s.log);
  const last = useStore((s) => s.last.Captain);
  const steer = canSteer(view);
  const { phase } = state;
  useEffect(() => setFresh(false), [phase]);

  if (phase === 'planning')
    return (
      <div className="line" role="status">
        <span className="spin" aria-hidden />
        <div className="grow">
          <b>The Captain is planning</b>
          <small>{last ? last.text : `${state.captain ? `${nameOf(view, state.captain.member)}'s ${PROVIDER_NAMES[state.captain.provider]}` : 'It'} reads the repository. This can take a few minutes.`}</small>
        </div>
        {steer && <Do run={() => crew.command({ do: 'stop' })}>Stop</Do>}
      </div>
    );

  if (phase === 'review')
    return (
      <div className="line">
        <div className="grow">
          <b>The plan is ready: {plural(state.plan?.tasks.length ?? 0, 'task')}</b>
          <small>{state.goal}</small>
        </div>
        {steer ? (
          <button className="btn main" onClick={() => set({ planHidden: false })}>
            Review the plan
          </button>
        ) : (
          <button className="btn" onClick={() => set({ planHidden: false })}>
            Look at the plan
          </button>
        )}
      </div>
    );

  if (phase === 'running' || phase === 'paused' || (phase === 'finished' && !fresh)) {
    const tasks = shownTasks(state.tasks);
    const n = (s: string[]) => tasks.filter((t) => s.includes(t.state)).length;
    const failed = n(['failed']);
    const done = phase === 'finished';
    const stuck = !n(['running', 'offered', 'done']) && !state.members.some((m) => m.online && m.workers.length > 0);
    return (
      <>
        <div className="progress" role="img" aria-label={`${n(['merged'])} of ${tasks.length} tasks merged`}>
          {tasks.map((t) => (
            <button key={t.id} className={`seg ${t.state}`} style={{ '--who': colorOf(view, t.assignee) } as React.CSSProperties} title={t.title} aria-label={t.title} onClick={() => set({ selection: { kind: 'task', id: t.id } })} />
          ))}
        </div>
        <div className="line">
          <div className="grow">
            <b>
              {done ? (failed ? `Stopped: ${n(['merged'])} of ${tasks.length} merged, ${failed} failed` : `Finished: ${plural(n(['merged']), 'task')} merged`) : `${n(['merged'])} of ${tasks.length} merged, ${n(['running', 'offered', 'split', 'done'])} in progress`}
              {phase === 'paused' && ', paused'}
            </b>
            <small className={done ? 'whole' : ''}>{done ? `The result is on the branch ${state.integration}. Your main branch is unchanged.` : stuck ? 'No laptop can take work now. It goes on as soon as one can.' : (log[log.length - 1]?.text ?? state.goal)}</small>
          </div>
          {phase === 'paused' && steer && (
            <Do className="btn main" run={() => crew.command({ do: 'resume' })}>
              Resume
            </Do>
          )}
          {!done && steer && <Do run={() => crew.command({ do: 'stop' })}>Stop</Do>}
          {done && (
            <>
              {!view.remote && (
                <Copy className="btn" text={`git fetch origin && git merge origin/${state.integration}`}>
                  Copy merge command
                </Copy>
              )}
              {steer && (
                <button className="btn" onClick={() => setFresh(true)}>
                  New goal
                </button>
              )}
              {view.remote ? (
                <Do className="btn main" run={() => crew.openResult()}>
                  See the result
                </Do>
              ) : (
                <Do className="btn main" run={async () => toast(`The project is in ${await crew.openResult()}`)}>
                  Open the result
                </Do>
              )}
            </>
          )}
        </div>
      </>
    );
  }

  if (!steer)
    return (
      <div className="line">
        <div className="grow">
          <b>{nameOf(view, state.owner)} gives the goal</b>
          <small>{state.members.length > 1 ? 'Your laptop gets tasks as soon as the plan starts.' : ''}</small>
        </div>
      </div>
    );

  const plan = () => crew.command({ do: 'plan', goal: text });
  return (
    <form className="goal" onSubmit={(e) => (e.preventDefault(), void attempt(plan))}>
      <textarea
        aria-label="Goal"
        rows={2}
        value={text}
        placeholder="What do you want to build? Say who it is for and what must work."
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim() && void attempt(plan)}
      />
      <div className="line">
        <span className="lead">Captain</span>
        <CaptainPick view={view} onPick={(captain) => void attempt(() => crew.command({ do: 'captain', captain }))} />
        <span className="grow" />
        {fresh && (
          <button type="button" className="btn quiet" onClick={() => setFresh(false)}>
            Back to the result
          </button>
        )}
        <button className="btn main" disabled={!text.trim() || !state.captain}>
          Make a plan
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ questions to this person */

/** What workers ask people, and nobody answered yet. */
function openQuestions(view: TeamView) {
  const answered = new Set(view.history.map((m) => m.replyTo));
  const steer = canSteer(view);
  return view.history.filter((m) => m.kind === 'ask' && m.to === 'human' && !answered.has(m.id) && (m.from.member === view.me || steer) && Date.now() - m.at < 20 * 60_000);
}

function Asks({ view, low }: { view: TeamView; low: number }) {
  const asks = useStore((s) => s.asks);
  const open = openQuestions(view);
  if (!asks.length && !open.length && !view.status.problem) return null;
  return (
    <aside className="asks" style={{ bottom: low }} aria-label="Questions for you" aria-live="polite">
      {view.status.problem && (
        <div className="paper ask">
          <b>{view.remote ? 'Your' : 'This'} laptop cannot take work</b>
          <p>{view.status.problem}</p>
          <Do run={() => crew.checkAgain()}>Check again</Do>
        </div>
      )}
      {asks.slice(0, 3).map((a) => (
        <Approve key={a.id} ask={a} view={view} />
      ))}
      {asks.length > 3 && <p className="paper more">{asks.length - 3} more waiting</p>}
      {open.slice(-2).map((m) => (
        <Reply key={m.id} from={m.from.name} to={m.from.name} text={m.text} id={m.id} at={m.at} />
      ))}
    </aside>
  );
}

function Approve({ ask, view }: { ask: Ask; view: TeamView }) {
  const { req } = ask;
  const task = req.kind === 'task';
  return (
    <div className="paper ask">
      <b>{task ? `Allow "${req.task.title}"?` : `Allow a ${req.job.kind === 'plan' ? 'planning' : 'Captain'} call?`}</b>
      <p>
        <Provider id={(task ? req.worker.provider : req.job.provider) as ProviderId} model={task ? req.worker.model : req.job.model} />
        {task ? ` as ${req.worker.name}, on your laptop` : ` for "${req.goal}"`}
      </p>
      {task && (
        <details>
          <summary>What it will do</summary>
          <p className="pre">{req.task.prompt}</p>
          <p>
            Files: <code>{req.task.owns.join(', ')}</code>
          </p>
        </details>
      )}
      <div className="row">
        <Do className="btn main" run={() => crew.answer(ask.id, true)}>
          Allow
        </Do>
        <Do run={() => crew.answer(ask.id, false)}>No</Do>
        {!view.remote && (
          <Do className="btn quiet" run={() => crew.answer(ask.id, true, true)} title={`Tasks from ${view.state.name} and other teams start without asking. You can change it in the Toolbox.`}>
            Always allow
          </Do>
        )}
      </div>
    </div>
  );
}

function Reply({ from, to, text, id, at }: { from: string; to: string; text: string; id: string; at: number }) {
  const [answer, setAnswer] = useState('');
  const send = () => crew.say(to, answer, id);
  return (
    <form className="paper ask" onSubmit={(e) => (e.preventDefault(), answer.trim() && void attempt(send))}>
      <b>
        {from} asks <small>{clock(at)}</small>
      </b>
      <p>{text}</p>
      <span className="join">
        <input aria-label={`Answer to ${from}`} value={answer} onChange={(e) => setAnswer(e.target.value)} />
        <button className="btn main" disabled={!answer.trim()}>
          Answer
        </button>
      </span>
    </form>
  );
}

/* ------------------------------------------------------------------ invite */

function Invite({ view }: { view: TeamView }) {
  const tunnel = useStore((s) => s.boot?.tunnel);
  const meeting = useStore((s) => s.boot?.meeting);
  const { state } = view;
  const close = () => set({ inviteOpen: false });
  const local = state.via === 'lan';
  return (
    <Modal title="Invite people" onClose={close}>
      {local ? (
        <div className={state.internet?.since ? 'note' : 'note bad'}>
          <p>
            <b>This link works only for laptops on this Wi-Fi.</b> {meeting ? 'Go online, and it works from anywhere.' : 'For people anywhere else, go online first and send the new link.'}
          </p>
          <GoOnline view={view} tunnel={!!tunnel} then="The new link appears here." />
        </div>
      ) : (
        <p>Send this link to your teammates. Opening it starts Forge Crew on their laptop.</p>
      )}
      <p className="cmd">
        <code>{view.invite}</code>
        <Copy className={local ? 'btn' : 'btn main'} text={view.invite}>
          {local ? 'Copy link for this Wi-Fi' : 'Copy link'}
        </Copy>
      </p>
      <dl className="facts">
        <dt>Address</dt>
        <dd>
          <code>{state.relay}</code>
        </dd>
        <dt>Team code</dt>
        <dd>
          <code>{view.code}</code>
        </dd>
        <dt>Passcode</dt>
        <dd>
          <code>{view.passcode}</code>
        </dd>
      </dl>
      <p className="note">Anybody with the link can join and send tasks to your AI tools, so share it only with your team. They also need to be allowed to push to {state.remote.startsWith('http') || state.remote.includes('@') ? <code>{state.remote.replace(/\/\/[^@/]*@/, '//')}</code> : 'the repository'}.</p>
      {!local && <p className="note">The link works from anywhere{state.via === 'tunnel' ? ' while a main laptop is open' : ''}.{state.relay.endsWith('.trycloudflare.com') ? ' It changes when the main laptop does.' : ''}</p>}
    </Modal>
  );
}
