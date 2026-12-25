// The first screen on a phone: sign in to the team.
import { useEffect, useState } from 'react';
import { normalizeTeamCode, readPhoneUrl, relayOf } from '../core/phone.js';
import { watchDemo } from '../desktop/renderer/store.js';
import { Field } from '../desktop/renderer/ui.js';
import { home, link, remote, returning, secure, staySignedIn } from './connect.js';
import { SignInError } from './remote.js';

const known = !!(link.team && link.pass && link.who);

export function Login() {
  const [f, setF] = useState({ relay: link.relay ?? '', team: link.team ?? '', pass: link.pass ?? '', who: link.who ?? '', password: '' });
  const [all, setAll] = useState(!known);
  const [stay, setStay] = useState(true);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState('');
  const [waiting, setWaiting] = useState(returning && !remote.over ? 'Connecting to your team' : '');
  const put = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));

  useEffect(() => void home.then((at) => at && setF((x) => (x.relay ? x : { ...x, relay: at }))), []);
  useEffect(
    () =>
      remote.on((e) => {
        if (e.type === 'waiting') setWaiting(e.text);
        if (e.type === 'signed-out') (setWaiting(''), setBad(e.reason));
      }),
    [],
  );

  /** People paste the whole link into the first field they see. */
  const address = (v: string) => {
    const l = v.includes('#') ? readPhoneUrl(v.slice(v.indexOf('#'))) : {};
    if (l.team) put({ relay: l.relay ?? relayOf(v.split('#')[0]), team: l.team, pass: l.pass ?? '', who: l.who ?? f.who });
    else put({ relay: v });
  };

  const signIn = async () => {
    setBad('');
    const relay = relayOf(f.relay, secure);
    if (secure && relay.startsWith('ws:')) return setBad(`This website reaches only teams that are online. Press "Go online" on the main laptop, or open ${relay.replace('ws', 'http')} while you are on its Wi-Fi.`);
    setBusy(true);
    try {
      staySignedIn(stay);
      await remote.signIn({ ...f, relay, team: normalizeTeamCode(f.team) });
    } catch (e) {
      const code = e instanceof SignInError ? e.code : '';
      setBad((e as Error).message);
      if (code === 'password') put({ password: '' });
      else if (code !== 'locked' && code !== 'off') setAll(true);
    } finally {
      setBusy(false);
    }
  };

  if (waiting)
    return (
      <main className="setup">
        <div className="paper login" role="status">
          <h1>Forge Crew</h1>
          <p className="row">
            <span className="spin" aria-hidden /> {waiting}
          </p>
          <button className="btn" onClick={() => (void remote.leave(), setWaiting(''))}>
            Sign in again
          </button>
        </div>
      </main>
    );

  const ready = f.relay.trim() && f.team.trim() && f.pass.trim() && f.who.trim() && f.password;
  return (
    <main className="setup">
      <div className="paper login">
        <h1>Forge Crew</h1>
        <p className="sub">{all ? 'Sign in to steer your team from here. The link in the app on your laptop fills most of this in: Toolbox, Phone.' : 'Sign in to steer your team from here.'}</p>
        <form onSubmit={(e) => (e.preventDefault(), ready && !busy && void signIn())}>
          {all ? (
            <>
              <Field label="Address of the team, or the whole link">
                <input value={f.relay} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="something.trycloudflare.com" onChange={(e) => address(e.target.value)} />
              </Field>
              <Field label="Team code">
                <input value={f.team} autoCapitalize="characters" autoCorrect="off" spellCheck={false} placeholder="K7QX-M2PD" onChange={(e) => put({ team: e.target.value })} />
              </Field>
              <Field label="Passcode of the team">
                <input value={f.pass} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} onChange={(e) => put({ pass: e.target.value })} />
              </Field>
              <Field label="Your name" hint="As the app on your laptop shows it.">
                <input name="username" value={f.who} autoComplete="username" autoCorrect="off" spellCheck={false} onChange={(e) => put({ who: e.target.value })} />
              </Field>
            </>
          ) : (
            <div className="who">
              <span>
                <b>{f.who}</b>
                <small>Team {normalizeTeamCode(f.team)}</small>
              </span>
              <button type="button" className="btn small" onClick={() => setAll(true)}>
                Change
              </button>
              <input name="username" value={f.who} autoComplete="username" readOnly hidden />
            </div>
          )}
          <Field label="Your phone password" hint="You chose it on your laptop: Toolbox, Phone.">
            <input name="password" type="password" value={f.password} autoComplete="current-password" autoFocus={!all} onChange={(e) => put({ password: e.target.value })} />
          </Field>
          <label className="tick">
            <input type="checkbox" checked={stay} onChange={(e) => setStay(e.target.checked)} />
            <span>Stay signed in on this device</span>
          </label>
          {bad && (
            <p className="note bad" role="alert">
              {bad}
            </p>
          )}
          <button className="btn main" disabled={!ready || busy} aria-busy={busy}>
            Sign in {busy && <span className="spin" aria-hidden />}
          </button>
          <button type="button" className="btn quiet" onClick={watchDemo}>
            Watch the demo
          </button>
        </form>
        <a className="licences" href="/licences.txt" target="_blank" rel="noopener">
          Free software, MIT License
        </a>
      </div>
    </main>
  );
}
