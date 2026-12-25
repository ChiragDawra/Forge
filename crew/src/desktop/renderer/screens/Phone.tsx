// Toolbox, Phone: the password, the code to scan, and the phones that are signed in.
import { useMemo, useState } from 'react';
import { encode } from 'uqr';
import { MIN_PASSWORD, phoneUrl, WEBSITE } from '../../../core/phone.js';
import type { Boot, TeamView } from '../../api.js';
import { crew } from '../bridge.js';
import { set, useStore } from '../store.js';
import { Copy, Do, Field } from '../ui.js';

export function Phone({ boot }: { boot: Boot }) {
  const view = useStore((s) => s.view);
  const [password, setPassword] = useState('');
  const [see, setSee] = useState(false);
  const [changing, setChanging] = useState(false);
  const save = async (p: string | null) => {
    set({ boot: await crew.setPhone(p) });
    setPassword('');
    setChanging(false);
  };

  return (
    <>
      <p>See your team on your phone and steer it: give goals, start plans, answer questions, write messages, change your workers. It is a page in the browser, so there is nothing to install.</p>
      {!boot.phone || changing ? (
        <form className="stack" onSubmit={(e) => e.preventDefault()}>
          <Field label={changing ? 'New password' : 'Choose a password for your phone'} hint={`At least ${MIN_PASSWORD} characters, and not one you use elsewhere. It never leaves this laptop.${changing ? ' Phones that are signed in have to sign in again.' : ''}`}>
            <span className="join">
              <input type={see ? 'text' : 'password'} value={password} autoComplete="new-password" spellCheck={false} onChange={(e) => setPassword(e.target.value)} />
              <button type="button" className="btn" onClick={() => setSee(!see)}>
                {see ? 'Hide' : 'Show'}
              </button>
            </span>
          </Field>
          <div className="row">
            <Do className="btn main" disabled={password.trim().length < MIN_PASSWORD} run={() => save(password)}>
              {changing ? 'Change password' : 'Switch phone access on'}
            </Do>
            {changing && (
              <button type="button" className="btn" onClick={() => setChanging(false)}>
                Keep the old one
              </button>
            )}
          </div>
        </form>
      ) : (
        <>
          {view && !view.demo ? <Reach view={view} tunnel={boot.tunnel} /> : <p className="note">Open or create a team. The code for your phone is shown here then.</p>}
          {view && !view.demo && <Devices view={view} />}
          <div className="row">
            <button className="btn" onClick={() => setChanging(true)}>
              Change password
            </button>
            <Do className="btn quiet" run={() => save(null)}>
              Switch phone access off
            </Do>
          </div>
        </>
      )}
    </>
  );
}

function Reach({ view, tunnel }: { view: TeamView; tunnel: boolean }) {
  const { state } = view;
  const me = state.members.find((m) => m.id === view.me);
  const twins = state.members.filter((m) => m.name.toLowerCase() === me?.name.toLowerCase()).length > 1;
  const url = phoneUrl({ relay: state.relay, team: view.code, pass: view.passcode, who: twins || !me ? view.me : me.name }, WEBSITE);
  const online = state.relay.startsWith('wss:');
  const goOnline = view.status.host && !online && (
    tunnel ? (
      <Do run={() => crew.goOnline()} done="The team is online. Scan the new code.">
        Go online
      </Do>
    ) : (
      <p>To use it from anywhere, install cloudflared (free, no account), then come back here.</p>
    )
  );

  if (/^ws:\/\/(127\.|localhost|\[::1])/.test(state.relay))
    return (
      <div className="note">
        <p>So far only this laptop can reach this team. Choose how your phone gets to it:</p>
        <div className="row wrap">
          {view.status.host && (
            <Do className="btn main" run={() => crew.openWifi()} done="Scan the code with your phone.">
              Over this Wi-Fi
            </Do>
          )}
          {goOnline}
        </div>
        {tunnel && <small>The Wi-Fi is quicker. Going online works from anywhere and can take a minute.</small>}
      </div>
    );

  return (
    <div className="reach">
      <Qr text={url} />
      <div className="stack">
        <h3>Scan this with your phone's camera</h3>
        <p>{online ? 'It works from anywhere while the app is open on the main laptop.' : 'Your phone has to be on the same Wi-Fi as the main laptop.'} Then type your password. Your browser can put the page on the home screen, like an app.</p>
        <Copy className="btn" text={url}>
          Copy the link instead
        </Copy>
        <small>The code holds the passcode of the team, so do not post pictures of it.{online ? '' : ' On this Wi-Fi the page itself is not encrypted, only what it says to the team. In a network you do not trust, go online instead.'}</small>
        {goOnline}
      </div>
    </div>
  );
}

function Qr({ text }: { text: string }) {
  const { size, d } = useMemo(() => {
    const q = encode(text, { ecc: 'M', border: 3 });
    let d = '';
    q.data.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)));
    return { size: q.size, d };
  }, [text]);
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Code for the camera of your phone" shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={d} fill="#16211e" />
    </svg>
  );
}

function Devices({ view }: { view: TeamView }) {
  const mine = (view.state.phones ?? []).filter((p) => p.member === view.me);
  if (!mine.length) return <p className="note">No phone is signed in to this team.</p>;
  return (
    <>
      <h3>Signed in as you</h3>
      <ul className="list">
        {mine.map((p) => (
          <li key={p.pub}>
            <span className="grow">
              <b>{p.name}</b>
              <small>since {new Date(p.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
            </span>
            <Do className="btn small" run={() => crew.command({ do: 'sign-out', phone: p.pub })}>
              Sign out
            </Do>
          </li>
        ))}
      </ul>
    </>
  );
}
