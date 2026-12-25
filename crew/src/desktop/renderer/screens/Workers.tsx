// The worker studio: make, change, copy and pause the workers of this laptop.
import { useState } from 'react';
import { effortsFor, MAX_WORKERS, PROVIDER_NAMES, type ProviderId } from '../../../core/providers.js';
import { newWorkerId, WORKER_TYPES, type WorkerType } from '../../../core/worker-types.js';
import type { Boot, Profile, WorkerSetup } from '../../api.js';
import { HERE, onPhone } from '../bridge.js';
import { set, toast, useStore } from '../store.js';
import { Chips, Do, effortName, EffortPick, Field, ModelPick, Provider } from '../ui.js';

const MAX_TEXT = 4000;
const RULES = { none: 'No commands', dev: 'Development commands', all: 'Everything' };

interface P {
  boot: Boot;
  save: (patch: Partial<Profile>) => Promise<unknown>;
}

const typeOf = (w: WorkerSetup): WorkerType | undefined => WORKER_TYPES.find((t) => t.role === w.role);

export function Workers({ boot, save }: P) {
  const { profile } = boot;
  const edit = useStore((s) => s.editWorker);
  const view = useStore((s) => s.view);
  const usable = boot.found.filter((f) => !profile.off?.includes(f.id));
  // Without own settings, every AI tool found here is one worker.
  const list: WorkerSetup[] = (profile.workers?.length ? profile.workers : usable.map((f) => ({ name: '', provider: f.id }))).map((w, i) => ({ ...w, id: (w as WorkerSetup).id ?? String(i + 1) }));
  const max = profile.maxWorkers ?? 3;
  const live = view && !view.practice && !view.demo ? view.state.members.find((m) => m.id === view.me)?.workers : undefined;
  const named = (w: WorkerSetup, i: number) => w.name || live?.find((x) => x.id === `${view!.me}:${w.id}`)?.name || `Worker ${i + 1}`;
  const open = (id: string | null) => set({ editWorker: id });
  const keep = async (next: WorkerSetup[]) => {
    await save({ workers: next, maxWorkers: Math.max(max, next.filter((x) => !x.off).length) });
    open(null);
  };

  if (edit) {
    const old = list.find((w) => w.id === edit);
    return (
      <Editor
        key={edit}
        boot={boot}
        usable={usable.map((f) => f.id)}
        start={old ?? { id: newWorkerId(), name: '', provider: usable[0]?.id ?? 'claude' }}
        isNew={!old}
        taken={list.filter((w) => w.id !== edit).map((w) => w.name.toLowerCase())}
        close={() => open(null)}
        store={(w) => keep(old ? list.map((x) => (x.id === w.id ? w : x)) : [...list, w])}
        copy={
          old && list.length < MAX_WORKERS
            ? async (w) => {
                await keep([...list, { ...w, id: newWorkerId(), name: '' }]);
                toast('Copied. The copy gets a name of its own.');
              }
            : undefined
        }
        remove={old && list.length > 1 ? () => keep(list.filter((x) => x.id !== old.id)) : undefined}
      />
    );
  }

  return (
    <>
      <p>Each worker is one agent that takes one task at a time. Give it a tool, a model, how hard it should think, and your own instructions.</p>
      {view?.practice && <p className="note">The practice team uses pretend agents. What you change here counts in your real teams.</p>}
      <div className="workers">
        {list.map((w, i) => (
          <button key={w.id} className={`workercard${w.off ? ' off' : ''}`} onClick={() => open(w.id!)}>
            <b>{named(w, i)}</b>
            <span>{typeOf(w)?.title ?? w.role ?? 'Any task'}</span>
            <Provider id={w.provider} model={w.model ?? profile.models?.[w.provider]} />
            <small>{[w.off ? 'Paused' : '', w.effort ? `${effortName(w.effort)} effort` : '', w.commands === 'none' ? 'no commands' : '', w.instructions ? 'own instructions' : ''].filter(Boolean).join(', ') || 'Usual settings'}</small>
          </button>
        ))}
        <button className="workercard new" disabled={!usable.length || list.length >= MAX_WORKERS} onClick={() => open('new')}>
          <b>New worker</b>
          <span>{!usable.length ? `Needs an AI tool on ${HERE}` : list.length >= MAX_WORKERS ? `A laptop can have ${MAX_WORKERS}` : 'Tester, reviewer, designer or your own kind'}</span>
        </button>
      </div>
      <label className="inline">
        At most
        <select value={max} onChange={(e) => void save({ maxWorkers: Number(e.target.value) })}>
          {Array.from({ length: MAX_WORKERS }, (_, i) => (
            <option key={i}>{i + 1}</option>
          ))}
        </select>
        at the same time
      </label>
      {max > 6 && <p className="note">Many workers at once need memory and use up a plan quickly. Watch how {HERE} copes with 6 before you go higher.</p>}
      <label className="radio">
        <input type="checkbox" checked={profile.hiring !== false} onChange={(e) => void save({ hiring: e.target.checked })} />
        <span>
          <b>The Captain may add workers here</b>
          <small>While there is room, for the time of one goal.</small>
        </span>
      </label>
    </>
  );
}

interface E {
  boot: Boot;
  usable: ProviderId[];
  start: WorkerSetup;
  isNew: boolean;
  taken: string[];
  close: () => void;
  store: (w: WorkerSetup) => Promise<void>;
  copy?: (w: WorkerSetup) => Promise<void>;
  remove?: () => Promise<void>;
}

function Editor({ boot, usable, start, isNew, taken, close, store, copy, remove }: E) {
  const [w, setW] = useState(start);
  const [kind, setKind] = useState(typeOf(start)?.id ?? (start.role ? 'own' : ''));
  const { profile } = boot;
  const put = (patch: Partial<WorkerSetup>) => setW((x) => ({ ...x, ...patch }));
  const tool = boot.found.find((f) => f.id === w.provider);
  const levels = effortsFor(tool, w.model ?? profile.models?.[w.provider]);
  const skills = profile.skills ?? [];
  const laptop = profile.commands ?? 'dev';
  const text = w.instructions ?? '';
  const twin = !!w.name.trim() && taken.includes(w.name.trim().toLowerCase());

  const pickType = (id: string) => {
    const t = WORKER_TYPES.find((x) => x.id === id);
    setKind(id);
    // What the person wrote stays. Only the text of another type is replaced.
    const own = text.trim() && !WORKER_TYPES.some((x) => x.instructions === text.trim());
    put({ role: t?.role ?? '', ...(own ? {} : { instructions: t?.instructions ?? '' }), commands: t?.commands === 'none' ? 'none' : undefined, effort: t && levels.includes(t.effort) ? t.effort : w.effort });
  };
  /** A level the new model does not know would be left out later, so it goes now. */
  const pickModel = (provider: ProviderId, model?: string) => {
    const known = effortsFor(boot.found.find((f) => f.id === provider), model ?? profile.models?.[provider]);
    put({ provider, model, effort: w.effort && known.includes(w.effort) ? w.effort : undefined });
  };
  const ready: WorkerSetup = { ...w, name: w.name.trim(), role: w.role?.trim() || undefined, instructions: text.trim() || undefined };

  return (
    <>
      <div className="row">
        <button className="btn quiet small back" onClick={close}>
          All workers
        </button>
      </div>
      <h3 className="big">{isNew ? 'New worker' : w.name || 'Change this worker'}</h3>

      <Chips label="Kind of worker" value={kind} onPick={pickType} options={[...WORKER_TYPES.map((t) => ({ id: t.id, text: t.title, title: t.about })), { id: 'own', text: 'My own kind', title: 'You describe what it does' }]} />

      <div className="grid2">
        <Field label="Name" hint="People and other workers write to it by this name." error={twin ? 'Another worker here has this name.' : undefined}>
          <input value={w.name} maxLength={20} placeholder="Empty: it gets one" onChange={(e) => put({ name: e.target.value })} />
        </Field>
        <Field label="Role" hint="The Captain gives it tasks that fit this word.">
          <input value={w.role ?? ''} maxLength={40} placeholder="Any task" onChange={(e) => put({ role: e.target.value })} />
        </Field>
        <Field label="AI tool">
          <select value={w.provider} onChange={(e) => pickModel(e.target.value as ProviderId)}>
            {[...new Set([w.provider, ...usable])].map((id) => (
              <option key={id} value={id}>
                {PROVIDER_NAMES[id]}
                {usable.includes(id) ? '' : ` (not on ${HERE})`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Model">
          <ModelPick key={w.provider} label="Model" models={tool?.models} value={w.model} usual={profile.models?.[w.provider]} onPick={(m) => pickModel(w.provider, m)} />
        </Field>
      </div>

      <EffortPick levels={levels} value={w.effort} onPick={(effort) => put({ effort })} none={`${PROVIDER_NAMES[w.provider]} has no effort setting for this model.`} />

      <Field label="Your instructions" hint={`Added to every task it gets. They stay on ${HERE}. ${text.length} of ${MAX_TEXT} characters.`}>
        <textarea rows={5} maxLength={MAX_TEXT} value={text} placeholder="How should it work? What should it always do, or never do?" onChange={(e) => put({ instructions: e.target.value })} />
      </Field>

      <div className="grid2">
        <Field label="Commands it may run" hint={onPhone ? 'From here you can only allow less than before.' : 'Never more than this laptop allows.'}>
          <select value={w.commands ?? ''} onChange={(e) => put({ commands: (e.target.value || undefined) as WorkerSetup['commands'] })}>
            <option value="">Like {HERE}: {RULES[laptop].toLowerCase()}</option>
            {laptop === 'all' && <option value="dev">{RULES.dev}</option>}
            {laptop !== 'none' && <option value="none">{RULES.none}</option>}
          </select>
        </Field>
        <Field label="Skills it sees">
          <select value={w.skills ? 'some' : ''} disabled={!skills.length} onChange={(e) => put({ skills: e.target.value ? [...skills] : undefined })}>
            <option value="">{skills.length ? 'All that are switched on' : 'No skills are switched on'}</option>
            {skills.length > 0 && <option value="some">Only these</option>}
          </select>
        </Field>
      </div>
      {w.skills && skills.length > 0 && (
        <div className="ticks">
          {skills.map((s) => (
            <label key={s} className="tick">
              <input type="checkbox" checked={w.skills!.includes(s)} onChange={(e) => put({ skills: e.target.checked ? [...w.skills!, s] : w.skills!.filter((x) => x !== s) })} />
              <span>{s}</span>
            </label>
          ))}
        </div>
      )}

      <div className="row wrap">
        <Do className="btn main" disabled={twin || !usable.length} run={() => store(ready)}>
          {isNew ? 'Create worker' : 'Save'}
        </Do>
        {!isNew && <Do run={() => store({ ...ready, off: !w.off })}>{w.off ? 'Let it work again' : 'Pause it'}</Do>}
        {copy && <Do run={() => copy(ready)}>Make a copy</Do>}
        {remove && (
          <Do className="btn quiet" run={remove}>
            Remove
          </Do>
        )}
      </div>
    </>
  );
}
