// The plan before it starts: contracts on one side, tasks by laptop on the other.
import { useMemo, useState } from 'react';
import { findMember, validatePlan, type Plan, type PlannedTask } from '../../../core/plan.js';
import type { ProviderId } from '../../../core/protocol.js';
import { PROVIDER_NAMES } from '../../../core/providers.js';
import type { TeamView } from '../../api.js';
import { crew } from '../bridge.js';
import { set } from '../store.js';
import { canSteer, colorOf, Do, Md, Modal, plural, Provider, Swatch } from '../ui.js';

export function PlanReview({ view }: { view: TeamView }) {
  const { state } = view;
  const [plan, setPlan] = useState<Plan>(() => structuredClone(state.plan!));
  const [comment, setComment] = useState('');
  const [editing, setEditing] = useState(false);
  const steer = canSteer(view);
  const problems = useMemo(() => validatePlan(plan), [plan]);
  // Problems only the main laptop can see, because it knows the files. They count until something is changed.
  const more = JSON.stringify(plan) === JSON.stringify(state.plan) ? (state.planProblems ?? []).filter((p) => !problems.includes(p)) : [];
  const all = [...problems, ...more];
  const change = (id: string, patch: Partial<PlannedTask>) => setPlan((p) => ({ ...p, tasks: p.tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  const remove = (id: string) => setPlan((p) => ({ ...p, tasks: p.tasks.filter((t) => t.id !== id).map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => d !== id) })) }));
  const close = () => set({ planHidden: true });

  const groups = [...state.members.map((m) => ({ id: m.id, name: `${m.name}'s laptop`, tasks: plan.tasks.filter((t) => findMember(state.members, t.assignee)?.id === m.id) })), { id: '', name: 'Whoever is free', tasks: plan.tasks.filter((t) => !findMember(state.members, t.assignee)) }].filter((g) => g.tasks.length);

  return (
    <Modal
      wide
      title="Review the plan"
      onClose={close}
      foot={
        steer ? (
          <>
            <span className="join grow">
              <input aria-label="What should change?" placeholder="What should change? The Captain plans again." value={comment} onChange={(e) => setComment(e.target.value)} />
              <Do disabled={!comment.trim()} run={() => crew.command({ do: 'plan', goal: state.goal, comment })}>
                Plan again
              </Do>
            </span>
            <Do className="btn quiet" run={() => crew.command({ do: 'drop-plan' })}>
              Drop it
            </Do>
            <Do className="btn main" disabled={all.length > 0} run={() => crew.command({ do: 'run', plan })}>
              Start
            </Do>
          </>
        ) : undefined
      }
    >
      <p className="goaltext">{state.goal}</p>
      {all.length > 0 && (
        <div className="note bad" role="alert">
          <b>Fix this before the start</b>
          {all.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      <div className="review">
        <section>
          <h3>
            Contracts
            {steer && (
              <button className="btn quiet small" onClick={() => setEditing(!editing)}>
                {editing ? 'Done' : 'Edit'}
              </button>
            )}
          </h3>
          <small>Decisions every worker follows, on every laptop and with every AI tool.</small>
          {editing ? <textarea className="code" rows={22} value={plan.contracts} onChange={(e) => setPlan({ ...plan, contracts: e.target.value })} /> : <Md text={plan.contracts.replace(/^#+\s*contracts\s*\n+/i, '') || 'None.'} />}
        </section>
        <section>
          <h3>{plural(plan.tasks.length, 'task')}</h3>
          <small>Laptop and tool are wishes. If that worker is busy or gone, another one does it.</small>
          {plan.hires && plan.hires.length > 0 && (
            <p className="note">
              The Captain also wants {plan.hires.map((h) => `a ${h.role} on ${h.member}'s laptop (${PROVIDER_NAMES[h.provider as ProviderId] ?? h.provider})`).join(', ')}.
              {steer && (
                <button className="btn quiet small" onClick={() => setPlan({ ...plan, hires: [] })}>
                  Without extra workers
                </button>
              )}
            </p>
          )}
          {groups.map((g) => (
            <div key={g.id} className="group">
              <h4>
                <Swatch color={colorOf(view, g.id)} /> {g.name}
              </h4>
              {g.tasks.map((t) => (
                <details key={t.id} className="planned">
                  <summary>
                    <b>{t.title}</b>
                    {t.provider && t.provider in PROVIDER_NAMES && <Provider id={t.provider as ProviderId} model={t.model} />}
                    <small className="cut">{t.dependsOn.length ? `After ${t.dependsOn.map((d) => plan.tasks.find((x) => x.id === d)?.title ?? d).join(', ')}` : 'Starts at once'}</small>
                  </summary>
                  {steer ? <textarea rows={4} aria-label={`Instructions for ${t.title}`} value={t.prompt} onChange={(e) => change(t.id, { prompt: e.target.value })} /> : <p className="pre">{t.prompt}</p>}
                  <p>
                    {t.owns.map((o) => (
                      <code key={o} className="file">
                        {o}
                      </code>
                    ))}
                  </p>
                  {steer && (
                    <div className="row">
                      <select aria-label={`Laptop for ${t.title}`} value={findMember(state.members, t.assignee)?.name ?? ''} onChange={(e) => change(t.id, { assignee: e.target.value || undefined, provider: undefined, model: undefined })}>
                        <option value="">Whoever is free</option>
                        {state.members.map((m) => (
                          <option key={m.id} value={m.name}>
                            {m.name}'s laptop
                          </option>
                        ))}
                      </select>
                      <button className="btn" onClick={() => remove(t.id)}>
                        Remove
                      </button>
                    </div>
                  )}
                </details>
              ))}
            </div>
          ))}
        </section>
      </div>
    </Modal>
  );
}
