// Create a team, or join one.
import { useState } from 'react';
import type { Boot, HostOptions } from '../../api.js';
import { crew } from '../bridge.js';
import { attempt, getStore, set } from '../store.js';
import { Do, Field } from '../ui.js';

const back = () => set({ screen: 'start', invite: '' });

export function Setup({ mode, boot }: { mode: 'create' | 'join'; boot: Boot }) {
  return (
    <main className="setup">
      <div className="paper">
        <button className="btn quiet small back" onClick={back}>
          Back
        </button>
        {mode === 'create' ? <Create boot={boot} /> : <Join boot={boot} />}
      </div>
    </main>
  );
}

function Create({ boot }: { boot: Boot }) {
  const [name, setName] = useState('');
  const [who, setWho] = useState<'team' | 'alone'>('team');
  const [remote, setRemote] = useState('');
  const [connect, setConnect] = useState<HostOptions['connect']>('lan');
  const [relay, setRelay] = useState('');
  const [repo, setRepo] = useState<{ url: string; ok: boolean; text: string } | null>(null);
  const alone = who === 'alone';
  const checked = repo?.url === remote.trim() ? repo : null;

  const check = async () => {
    const url = remote.trim();
    const r = await crew.checkRepo(url);
    const res = { url, ok: r.ok, text: r.ok ? (r.empty ? 'Found. It is empty, which is fine.' : 'Found, and this laptop may push to it.') : (r.error ?? 'Git cannot reach this repository.') };
    setRepo(res);
    return res;
  };
  const create = async () => {
    if (!name.trim()) throw new Error('Give the team a name.');
    if (!alone && !(checked ?? (await check())).ok) throw new Error('Everybody saves work in this repository, so git must be able to push to it from here.');
    await crew.host({ name: name.trim(), remote: remote.trim() || undefined, alone, connect: alone ? 'lan' : connect, relay });
  };

  return (
    <form onSubmit={(e) => (e.preventDefault(), void attempt(create))}>
      <h1>Create a team</h1>
      <Field label="Team name">
        <input autoFocus value={name} maxLength={40} placeholder="Night Market" onChange={(e) => setName(e.target.value)} />
      </Field>

      <fieldset className="choice">
        <legend>Who works on it?</legend>
        <Radio name="who" checked={!alone} onChange={() => setWho('team')} title="Several laptops" text="Work travels through a git repository that everybody can push to." />
        <Radio name="who" checked={alone} onChange={() => setWho('alone')} title="Only this laptop" text="All your AI tools as one team. Works with a folder on this laptop, or with a new project." />
      </fieldset>

      <Field
        label={alone ? 'Repository (leave empty for a new project)' : 'Repository address'}
        hint={checked?.ok ? checked.text : alone ? 'An address, or a folder that has a git repository.' : 'For example the GitHub address. Teammates need to be collaborators there.'}
        error={checked && !checked.ok ? checked.text : undefined}
      >
        <span className="join">
          <input value={remote} spellCheck={false} placeholder={alone ? '' : 'https://github.com/you/project.git'} onChange={(e) => setRemote(e.target.value)} />
          {alone ? (
            <Do run={async () => setRemote((await crew.pickFolder()) ?? remote)}>Choose a folder</Do>
          ) : (
            <Do run={check} disabled={!remote.trim()}>
              Check
            </Do>
          )}
        </span>
      </Field>

      {!alone && (
        <fieldset className="choice">
          <legend>How do the laptops reach each other?</legend>
          <Radio name="net" checked={connect === 'lan'} onChange={() => setConnect('lan')} title="Same network" text="Everybody sits on this Wi-Fi. The invite link works nowhere else." />
          <Radio
            name="net"
            checked={connect === 'online'}
            disabled={!boot.tunnel}
            onChange={() => setConnect('online')}
            title="Online"
            text={boot.meeting ? 'From anywhere, through the meeting server of Forge Crew. Laptops on the same Wi-Fi still talk to each other directly.' : boot.tunnel ? 'From anywhere, through a free Cloudflare tunnel that starts on this laptop. The team can start at once. The link for others follows after a minute, or after ten and more when Cloudflare is busy.' : 'Needs cloudflared, which is free and needs no account. Install it, then press Check again on the first screen.'}
          />
          <Radio name="net" checked={connect === 'server'} onChange={() => setConnect('server')} title="Your own meeting server" text="For groups that run the relay from the guide." />
          {connect === 'server' && (
            <Field label="Address of the server">
              <input value={relay} spellCheck={false} placeholder="wss://relay.example.com" onChange={(e) => setRelay(e.target.value)} />
            </Field>
          )}
          <small>Messages between laptops are encrypted with the passcode of the team, whichever way they travel.</small>
        </fieldset>
      )}

      <div className="row end">
        <Do className="btn main" run={create}>
          Create team
        </Do>
      </div>
    </form>
  );
}

function Join({ boot }: { boot: Boot }) {
  const [invite, setInvite] = useState(getStore().invite);
  const [byCode, setByCode] = useState(false);
  const [relay, setRelay] = useState('');
  const [team, setTeam] = useState('');
  const [pass, setPass] = useState('');
  const has = boot.found.filter((f) => !boot.profile.off?.includes(f.id)).length;
  const join = () => crew.join(byCode ? { relay, team, pass } : { invite });

  return (
    <form onSubmit={(e) => (e.preventDefault(), void attempt(join))}>
      <h1>Join a team</h1>
      {!byCode ? (
        <Field label="Invite link" hint="It starts with forgecrew://join">
          <textarea autoFocus rows={3} spellCheck={false} value={invite} onChange={(e) => setInvite(e.target.value)} />
        </Field>
      ) : (
        <>
          <Field label="Address" hint="The owner sees it under Invite.">
            <input autoFocus value={relay} spellCheck={false} placeholder="ws://192.168.1.20:4820" onChange={(e) => setRelay(e.target.value)} />
          </Field>
          <Field label="Team code">
            <input value={team} spellCheck={false} placeholder="K7QX-M2PD" onChange={(e) => setTeam(e.target.value)} />
          </Field>
          <Field label="Passcode">
            <input value={pass} spellCheck={false} autoComplete="off" onChange={(e) => setPass(e.target.value)} />
          </Field>
        </>
      )}
      <button type="button" className="btn quiet small" onClick={() => setByCode(!byCode)}>
        {byCode ? 'Use the invite link' : 'Use a team code instead'}
      </button>
      <div className="note">
        <p>
          Join only teams of people you know. Your AI tools will work on tasks from this team in a separate copy of its repository.{' '}
          {boot.profile.autoApprove ? 'Tasks start without asking you, as set in the Toolbox.' : 'You are asked before each task starts.'}
        </p>
        {has === 0 && !boot.looking && <p>No AI tool was found here. You can still join, watch and steer, but this laptop gets no tasks.</p>}
      </div>
      <div className="row end">
        <Do className="btn main" run={join} disabled={byCode ? !(relay && team && pass) : !invite.trim()}>
          Join team
        </Do>
      </div>
    </form>
  );
}

export function Radio({ name, checked, onChange, title, text, disabled }: { name: string; checked: boolean; onChange: () => void; title: string; text: string; disabled?: boolean }) {
  return (
    <label className={`radio${disabled ? ' dim' : ''}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        <b>{title}</b>
        <small>{text}</small>
      </span>
    </label>
  );
}
