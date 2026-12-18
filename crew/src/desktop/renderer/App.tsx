import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';

declare global {
  interface Window {
    crew: any;
  }
}

type Provider = { id: string; version: string; model?: string };
type Member = { id: string; name: string; providers: Provider[]; connectors: string[]; busy: boolean };
type Task = { id: string; title: string; state: string; assignee?: string; provider?: string; owns?: string[]; summary?: string; error?: string };
type Approval = { id: string; req: { kind: 'task'; task: Task; provider: string } | { kind: 'plan'; provider: string; promptChars: number } };

const S: Record<string, CSSProperties> = {
  page: { fontFamily: 'system-ui, sans-serif', color: '#1d1d1f', background: '#f6f6f4', minHeight: '100vh', padding: 24, boxSizing: 'border-box' },
  card: { background: '#fff', border: '1px solid #e4e4e0', borderRadius: 10, padding: 16, marginBottom: 16 },
  input: { width: '100%', padding: 8, border: '1px solid #ccc', borderRadius: 6, marginBottom: 8, boxSizing: 'border-box', fontSize: 14 },
  btn: { padding: '8px 14px', borderRadius: 6, border: '1px solid #222', background: '#222', color: '#fff', cursor: 'pointer', marginRight: 8 },
  ghost: { padding: '8px 14px', borderRadius: 6, border: '1px solid #bbb', background: '#fff', cursor: 'pointer', marginRight: 8 },
  row: { display: 'flex', gap: 16, alignItems: 'flex-start' },
  mono: { fontFamily: 'ui-monospace, monospace', fontSize: 12 },
};

const Card = ({ title, children }: { title: string; children: ReactNode }) => (
  <div style={S.card}>
    <h3 style={{ marginTop: 0 }}>{title}</h3>
    {children}
  </div>
);

export function App() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [profile, setProfile] = useState<any>({ name: '', connectors: [] });
  const [state, setState] = useState<{ hosting: boolean; joined: boolean; roster: Member[]; orchestrator?: { member: string; provider: string }; tasks: Task[] }>({ hosting: false, joined: false, roster: [], tasks: [] });
  const [logs, setLogs] = useState<string[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [team, setTeam] = useState<{ team: string; pass: string; invite: string } | null>(null);
  const [error, setError] = useState('');
  const [plan, setPlan] = useState<any>(null);
  const [f, setF] = useState<Record<string, string>>({});
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  useEffect(() => {
    window.crew.detect().then((d: any) => {
      setProviders(d.providers);
      setProfile(d.profile);
    });
    const a = window.crew.onState(setState);
    const b = window.crew.onLog((l: string) => setLogs((x) => [...x.slice(-200), l]));
    const c = window.crew.onApproval((x: Approval) => setApprovals((q) => [...q, x]));
    return () => (a(), b(), c());
  }, []);

  const guard = (fn: () => Promise<void>) => async () => {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(String((e as Error).message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
  };
  const answer = (id: string, ok: boolean) => {
    window.crew.answer(id, ok);
    setApprovals((q) => q.filter((x) => x.id !== id));
  };
  const memberName = (id?: string) => state.roster.find((m) => m.id === id)?.name ?? '-';

  return (
    <div style={S.page}>
      <h2 style={{ marginTop: 0 }}>Forge Crew</h2>
      <p style={{ color: '#666', marginTop: -8 }}>
        This laptop: {profile.name || 'unnamed'} · coding CLIs: {providers.map((p) => p.id).join(', ') || 'none found'} · connectors: {profile.connectors.map((c: any) => c.name).join(', ') || 'none'}
      </p>
      {error && <div style={{ ...S.card, borderColor: '#d33', color: '#a00' }}>{error}</div>}

      {approvals.length > 0 && (
        <Card title="Ask me">
          {approvals.map((a) => (
            <div key={a.id} style={{ borderBottom: '1px solid #eee', paddingBottom: 8, marginBottom: 8 }}>
              {a.req.kind === 'plan' ? (
                <div>The owner wants this laptop's <b>{a.req.provider}</b> to plan the team's work (one call).</div>
              ) : (
                <div>
                  Run <b>{a.req.task.title}</b> with <b>{a.req.provider}</b>. It may only change: <span style={S.mono}>{a.req.task.owns?.join(', ')}</span>
                </div>
              )}
              <div style={{ marginTop: 6 }}>
                <button style={S.btn} onClick={() => answer(a.id, true)}>Allow</button>
                <button style={S.ghost} onClick={() => answer(a.id, false)}>Decline</button>
              </div>
            </div>
          ))}
        </Card>
      )}

      {!state.hosting && !state.joined && (
        <div style={S.row}>
          <div style={{ flex: 1 }}>
            <Card title="Create a team">
              <input style={S.input} placeholder="Git repo everyone can push to (https or ssh URL)" onChange={set('remote')} />
              <input style={S.input} placeholder="Relay address (blank = run one on this laptop)" onChange={set('relay')} />
              <input style={S.input} placeholder="Public relay address to put in the invite (optional)" onChange={set('publicRelay')} />
              <button
                style={S.btn}
                onClick={guard(async () => {
                  setTeam(await window.crew.host({ remote: f.remote, relay: f.relay, publicRelay: f.publicRelay }));
                })}
              >
                Create team
              </button>
            </Card>
          </div>
          <div style={{ flex: 1 }}>
            <Card title="Join a team">
              <input style={S.input} placeholder="Invite link (forgecrew://join?...)" onChange={set('invite')} />
              <div style={{ color: '#888', fontSize: 13, marginBottom: 8 }}>or</div>
              <input style={S.input} placeholder="Relay address (wss://...)" onChange={set('jrelay')} />
              <input style={S.input} placeholder="Team code" onChange={set('team')} />
              <input style={S.input} placeholder="Passcode" type="password" onChange={set('pass')} />
              <button style={S.btn} onClick={guard(async () => void (await window.crew.join({ invite: f.invite || undefined, relay: f.jrelay, team: f.team, pass: f.pass })))}>
                Join
              </button>
            </Card>
            <Card title="Connectors for every provider on this laptop">
              <input style={S.input} placeholder="Name, e.g. github" onChange={set('cname')} />
              <input style={S.input} placeholder="Command, e.g. npx (or leave blank and use a URL)" onChange={set('ccommand')} />
              <input style={S.input} placeholder="Arguments, comma separated" onChange={set('cargs')} />
              <input style={S.input} placeholder="Or remote URL (https://.../mcp)" onChange={set('curl')} />
              <input style={S.input} placeholder="Environment variable names to pass (comma separated, values stay in your env)" onChange={set('cenv')} />
              <button
                style={S.ghost}
                onClick={guard(async () => {
                  const c: any = { name: f.cname };
                  if (f.ccommand) (c.command = f.ccommand), (c.args = f.cargs ? f.cargs.split(',') : []);
                  if (f.curl) c.url = f.curl;
                  if (f.cenv) c.envFrom = f.cenv.split(',');
                  setProfile(await window.crew.addConnector(c));
                })}
              >
                Save connector
              </button>
            </Card>
          </div>
        </div>
      )}

      {team && (
        <Card title="Invite your team">
          <div>Team code: <b style={S.mono}>{team.team}</b> · Passcode: <b style={S.mono}>{team.pass}</b></div>
          <div style={{ ...S.mono, marginTop: 6, wordBreak: 'break-all' }}>{team.invite}</div>
        </Card>
      )}

      {state.hosting && (
        <Card title="Team and orchestrator">
          {state.roster.map((m) => (
            <div key={m.id} style={{ marginBottom: 6 }}>
              <b>{m.name}</b>{' '}
              {m.providers.map((p) => {
                const chosen = state.orchestrator?.member === m.id && state.orchestrator?.provider === p.id;
                return (
                  <button key={p.id} style={chosen ? S.btn : S.ghost} onClick={guard(() => window.crew.setOrchestrator({ member: m.id, provider: p.id }))}>
                    {p.id}
                    {chosen ? ' (orchestrator)' : ''}
                  </button>
                );
              })}
              {m.connectors.length > 0 && <span style={{ color: '#666' }}> connectors: {m.connectors.join(', ')}</span>}
            </div>
          ))}
          <textarea style={{ ...S.input, height: 70 }} placeholder="What should the team build?" onChange={set('goal')} />
          <button style={S.btn} onClick={guard(async () => setPlan(await window.crew.plan(f.goal)))}>Plan (one orchestrator call)</button>
          {plan && (
            <div style={{ marginTop: 12 }}>
              {plan.problems.length > 0 && <div style={{ color: '#a00' }}>Problems: {plan.problems.join(' ')}</div>}
              {plan.plan.tasks.map((t: any) => (
                <div key={t.id} style={S.mono}>
                  {t.id}: {t.title} [{t.owns.join(', ')}] {t.dependsOn.length ? `after ${t.dependsOn.join(', ')}` : ''}
                </div>
              ))}
              {plan.problems.length === 0 && (
                <button style={{ ...S.btn, marginTop: 8 }} onClick={guard(async () => (await window.crew.run(plan.plan), setPlan(null)))}>
                  Start these tasks
                </button>
              )}
            </div>
          )}
        </Card>
      )}

      {(state.hosting || state.joined) && (
        <Card title="Board">
          {state.tasks.length === 0 && <div style={{ color: '#888' }}>No tasks yet.</div>}
          {state.tasks.map((t) => (
            <div key={t.id} style={{ ...S.mono, marginBottom: 4 }}>
              {t.state.padEnd(9)} {t.id} · {t.title} · {memberName(t.assignee)} / {t.provider ?? '-'} {t.error ? `· ${t.error}` : ''}
            </div>
          ))}
        </Card>
      )}

      <Card title="Activity">
        <div style={{ ...S.mono, maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{logs.join('\n') || 'Nothing yet.'}</div>
      </Card>
    </div>
  );
}
