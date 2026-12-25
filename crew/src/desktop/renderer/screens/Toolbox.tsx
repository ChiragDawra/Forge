// Everything about this laptop: AI tools and limits, workers, connectors, skills.
import { useEffect, useState } from 'react';
import type { ProviderId } from '../../../core/protocol.js';
import { effortsFor, PROVIDER_NAMES } from '../../../core/providers.js';
import type { Boot, Connector, Profile, SkillInfo } from '../../api.js';
import { crew, HERE, onPhone } from '../bridge.js';
import { attempt, set, useStore, type Store } from '../store.js';
import { Copy, Do, effortName, Field, Modal, ModelPick, Provider, short } from '../ui.js';
import { Phone } from './Phone.js';
import { Radio } from './Setup.js';
import { Workers } from './Workers.js';

type Tab = Exclude<Store['toolbox'], false>;
/** From a phone nobody can change what may run on the laptop, so what decides that is not shown there. */
const TABS: [Tab, string][] = onPhone
  ? [['laptop', 'AI tools'], ['workers', 'Workers'], ['skills', 'Skills']]
  : [['laptop', 'AI tools'], ['workers', 'Workers'], ['connectors', 'Connectors'], ['skills', 'Skills'], ['phone', 'Phone']];

export function Toolbox({ boot, tab }: { boot: Boot; tab: Tab }) {
  const save = (patch: Partial<Profile>) => attempt(async () => set({ boot: await crew.saveProfile({ ...boot.profile, ...patch }) }));
  const close = () => set({ toolbox: false, editWorker: null });
  const away = useStore((s) => !!s.view?.remote && !s.view.state.members.find((m) => m.id === s.view!.me)?.online);
  if (away)
    return (
      <Modal title="Toolbox" onClose={close}>
        <p>These settings are kept on your laptop, and it is not connected to the team right now. Open Forge Crew there to see and change them.</p>
        <p className="sub">Everything about the team itself works from here without it.</p>
      </Modal>
    );
  return (
    <Modal wide tall title="Toolbox" onClose={close}>
      <p className="sub">{onPhone ? 'These settings belong to your laptop and apply to every team. What may run on it can only be changed there.' : 'These settings belong to this laptop. They stay here and apply to every team.'}</p>
      <div className="tabs" role="tablist" aria-label="Toolbox">
        {TABS.map(([id, name]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => set({ toolbox: id, editWorker: null })}>
            {name}
          </button>
        ))}
      </div>
      {tab === 'laptop' && <Laptop boot={boot} save={save} />}
      {tab === 'workers' && <Workers boot={boot} save={save} />}
      {tab === 'connectors' && <Connectors boot={boot} save={save} />}
      {tab === 'skills' && <Skills boot={boot} save={save} />}
      {tab === 'phone' && <Phone boot={boot} />}
    </Modal>
  );
}

interface P {
  boot: Boot;
  save: (patch: Partial<Profile>) => Promise<unknown>;
}

/** Saves when the person leaves the field, not at every key. */
function Text({ value, onSave, ...rest }: { value: string; onSave: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}

function Check({ checked, onChange, title, text }: { checked: boolean; onChange: (v: boolean) => void; title: string; text: string }) {
  return (
    <label className="radio">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <b>{title}</b>
        <small>{text}</small>
      </span>
    </label>
  );
}

function Laptop({ boot, save }: P) {
  const { profile, found } = boot;
  const me = useStore((s) => s.view?.state.members.find((m) => m.id === s.view!.me));
  const off = profile.off ?? [];
  const set1 = <T,>(all: Partial<Record<ProviderId, T>> | undefined, id: ProviderId, v: T | undefined) => ({ ...all, [id]: v });
  return (
    <>
      <div className="grid5 head" aria-hidden>
        <span>AI tool</span>
        <span>Usual model</span>
        <span>Usual effort</span>
        <span>Daily token cap</span>
        <span>Used today</span>
      </div>
      {found.map((f) => {
        const u = me?.usage[f.id];
        const levels = effortsFor(f, profile.models?.[f.id]);
        const effort = profile.efforts?.[f.id];
        return (
          <div key={f.id} className="grid5">
            <label className="tick">
              <input type="checkbox" checked={!off.includes(f.id)} onChange={(e) => void save({ off: e.target.checked ? off.filter((x) => x !== f.id) : [...off, f.id] })} />
              <Provider id={f.id} />
            </label>
            <span className="cell">
              <small aria-hidden>Usual model</small>
              <ModelPick label={`Usual model for ${PROVIDER_NAMES[f.id]}`} models={f.models} value={profile.models?.[f.id]} onPick={(m) => void save({ models: set1(profile.models, f.id, m) })} />
            </span>
            <span className="cell">
              <small aria-hidden>Usual effort</small>
            <select aria-label={`Usual effort for ${PROVIDER_NAMES[f.id]}`} disabled={!levels.length} value={effort && levels.includes(effort) ? effort : ''} onChange={(e) => void save({ efforts: set1(profile.efforts, f.id, e.target.value || undefined) })}>
              <option value="">{levels.length ? 'Its own default' : 'No setting'}</option>
              {levels.map((l) => (
                <option key={l} value={l}>
                  {effortName(l)}
                </option>
              ))}
            </select>
            </span>
            <span className="cell">
              <small aria-hidden>Daily token cap</small>
              <Text aria-label={`Daily token cap for ${PROVIDER_NAMES[f.id]}`} inputMode="numeric" placeholder="No cap" value={profile.caps?.[f.id] ? String(profile.caps[f.id]) : ''} onSave={(v) => void save({ caps: set1(profile.caps, f.id, Number(v.replace(/\D/g, '')) || undefined) })} />
            </span>
            <span className="cell">
              <small>Used today</small>
              <span>{u ? short(u.input + u.output) : '0'}</span>
            </span>
          </div>
        );
      })}
      {!found.length && <p className="note bad">No AI tool found on {HERE}.</p>}
      <small>At its cap, or when it reports a usage limit, a tool rests and its tasks go to other workers.</small>
      {onPhone && <Do run={async () => set({ boot: await crew.detect() })}>Look for AI tools again</Do>}
      {!onPhone && <LaptopOnly boot={boot} save={save} />}
    </>
  );
}

function LaptopOnly({ boot: { profile }, save }: P) {
  return (
    <>
      <Field label="Another command-line agent" hint={<>{'{prompt}'} is replaced by the task. For example <code>aider --yes-always --message {'{prompt}'}</code></>}>
        <Text value={profile.customCommand ?? ''} spellCheck={false} placeholder="Empty: not used" onSave={(v) => void save({ customCommand: v.trim() || undefined })} />
      </Field>

      <fieldset className="choice">
        <legend>What may workers run on this laptop?</legend>
        <Radio name="commands" checked={(profile.commands ?? 'dev') === 'dev'} onChange={() => void save({ commands: 'dev' })} title="Development commands" text="Install, build, test and look around: npm, node, python, cargo and the like." />
        <Radio name="commands" checked={profile.commands === 'none'} onChange={() => void save({ commands: 'none' })} title="No commands" text="They only read and change files." />
        <Radio name="commands" checked={profile.commands === 'all'} onChange={() => void save({ commands: 'all' })} title="Everything" text="No limits. Only for a laptop or virtual machine you can lose, because teammates send the tasks." />
      </fieldset>
      <fieldset className="choice">
        <legend>Other</legend>
        <Check checked={!!profile.autoApprove} onChange={(v) => void save({ autoApprove: v })} title="Start tasks without asking me" text="Teammates' tasks use your AI tools at once." />
        <Check checked={profile.preferSubscription !== false} onChange={(v) => void save({ preferSubscription: v })} title="Never use API keys" text="Key variables are kept away from the tools, so they use your plan or free quota." />
        <Check checked={!!profile.ownSetup} onChange={(v) => void save({ ownSetup: v })} title="Load my own plugins and settings of each tool" text="Also your global instructions and hooks. Uses more tokens on every task." />
      </fieldset>
    </>
  );
}

function Connectors({ boot, save }: P) {
  const { profile, catalog } = boot;
  const mine = profile.connectors;
  const [c, setC] = useState<{ name: string; kind: 'command' | 'url'; value: string; env: string }>({ name: '', kind: 'command', value: '', env: '' });
  const add = (x: Connector) => save({ connectors: [...mine.filter((m) => m.name !== x.name), x] });
  const custom = async () => {
    const env = c.env.split(/[,\s]+/).filter(Boolean);
    const [command, ...args] = c.value.trim().split(/\s+/);
    await add(c.kind === 'url' ? { name: c.name.trim(), url: c.value.trim(), bearerEnv: env[0] } : { name: c.name.trim(), command, args, envFrom: env.length ? env : undefined });
  };
  return (
    <>
      <p>MCP servers that give workers more abilities. Add one here and every AI tool on this laptop gets it.</p>
      <ul className="list">
        {mine.map((m) => (
          <li key={m.name}>
            <span className="grow">
              <b>{m.name}</b>
              <small className="cut">{m.url ?? [m.command, ...(m.args ?? [])].join(' ')}</small>
            </span>
            <button className="btn small" onClick={() => void save({ connectors: mine.filter((x) => x !== m) })}>
              Remove
            </button>
          </li>
        ))}
        {catalog
          .filter((k) => !mine.some((m) => m.name === k.name))
          .map(({ title, about, ...k }) => (
            <li key={k.name} className="dim">
              <span className="grow">
                <b>{title}</b>
                <small>{about}</small>
              </span>
              <button className="btn small" onClick={() => void add(k)}>
                Add
              </button>
            </li>
          ))}
      </ul>
      <h3>Your own</h3>
      <div className="grid2">
        <Field label="Name">
          <input value={c.name} spellCheck={false} onChange={(e) => setC({ ...c, name: e.target.value })} />
        </Field>
        <Field label="Kind">
          <select value={c.kind} onChange={(e) => setC({ ...c, kind: e.target.value as 'command' })}>
            <option value="command">A program on this laptop</option>
            <option value="url">A web address</option>
          </select>
        </Field>
        <Field label={c.kind === 'url' ? 'Address' : 'Command'}>
          <input value={c.value} spellCheck={false} placeholder={c.kind === 'url' ? 'https://example.com/mcp' : 'npx -y some-mcp-server'} onChange={(e) => setC({ ...c, value: e.target.value })} />
        </Field>
        <Field label={c.kind === 'url' ? 'Variable with the token' : 'Variables it needs'} hint="Only names, like GITHUB_TOKEN. The secret stays in your environment.">
          <input value={c.env} spellCheck={false} onChange={(e) => setC({ ...c, env: e.target.value })} />
        </Field>
      </div>
      <Do run={custom} disabled={!c.name.trim() || !c.value.trim()}>
        Add connector
      </Do>
    </>
  );
}

const TEMPLATE = `---
name: my-skill
description: When to use this, in one sentence.
---

Write the steps here, as you would explain them to a new teammate.
`;

function Skills({ boot, save }: P) {
  const { profile } = boot;
  const team = useStore((s) => s.view);
  const [list, setList] = useState<SkillInfo[] | null>(null);
  const [edit, setEdit] = useState<{ name: string; text: string } | null>(null);
  useEffect(() => void attempt(async () => setList(await crew.skills())), []);
  const on = profile.skills ?? [];
  return (
    <>
      <p>Written know-how that workers open when a task needs it. It works with every AI tool, not only the one it was written for.</p>
      <ul className="list">
        {(list ?? []).map((s) => (
          <li key={s.name}>
            <label className="tick grow">
              <input type="checkbox" checked={on.includes(s.name)} onChange={(e) => void save({ skills: e.target.checked ? [...on, s.name] : on.filter((x) => x !== s.name) })} />
              <span>
                <b>{s.name}</b>
                <small className="cut2">{s.description || 'No description'}</small>
              </span>
            </label>
            {team && !team.practice && (
              <Do className="btn small" run={() => crew.shareSkill(s.name)} done={`"${s.name}" is in the team's repository now.`}>
                Share with the team
              </Do>
            )}
            {s.source === 'app' ? (
              <Do className="btn small" run={async () => setList(await crew.removeSkill(s.name))}>
                Delete
              </Do>
            ) : (
              <small>from Claude Code</small>
            )}
          </li>
        ))}
      </ul>
      {list && !list.length && <p className="note">No skills on {HERE} yet.</p>}
      {edit ? (
        <>
          <Field label="Name" hint="Lowercase letters, digits and dashes.">
            <input value={edit.name} spellCheck={false} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </Field>
          <Field label="Text">
            <textarea className="code" rows={10} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          </Field>
          <div className="row">
            <Do
              className="btn main"
              disabled={!edit.name.trim() || !edit.text.trim()}
              run={async () => {
                setList(await crew.saveSkill(edit.name.trim(), edit.text));
                setEdit(null);
              }}
            >
              Save skill
            </Do>
            <button className="btn" onClick={() => setEdit(null)}>
              Do not save
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="btn" onClick={() => setEdit({ name: '', text: TEMPLATE })}>
            Write a skill
          </button>
          <Copy className="btn quiet" text="~/.forge-crew/skills">
            Copy the folder path
          </Copy>
        </div>
      )}
    </>
  );
}
