// "Go online", used where people are invited and where a phone is connected.
import { useEffect, useState } from 'react';
import type { TeamView } from '../../api.js';
import { crew } from '../bridge.js';
import { useStore } from '../store.js';
import { Do } from '../ui.js';

/** The way to an address that works from anywhere, and what is happening on it. */
export function GoOnline({ view, tunnel, then }: { view: TeamView; tunnel: boolean; then: string }) {
  const meeting = useStore((s) => s.boot?.meeting);
  const { since, failed } = view.state.internet ?? {};
  const [, tick] = useState(0);
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [since]);
  if (since) {
    const min = Math.floor((Date.now() - since) / 60_000);
    return (
      <div className="stack" role="status">
        <div className="row">
          <span className="spin" aria-hidden />
          <span>
            {meeting ? 'Connecting to the meeting server' : 'Getting an internet address from Cloudflare'}{min > 0 ? `, for ${min} ${min === 1 ? 'minute' : 'minutes'} so far` : ''}. {then}
          </span>
        </div>
        <small>
          {failed ? `The last try did not work: ${failed} The app tries again by itself.` : meeting ? 'It mostly takes a second. If the meeting server is down, the app gets an address from Cloudflare instead, which can take some minutes.' : 'It mostly takes under a minute. When Cloudflare is busy it can take ten or more.'} You can close this and go on working.
        </small>
      </div>
    );
  }
  if (!view.status.host) return <small>Only the main laptop can go online.</small>;
  return (
    <div className="stack">
      {failed && <p>{failed}</p>}
      {!tunnel && <p>This needs the free program cloudflared, without an account. Install it on this laptop, then press the button.</p>}
      <div className="row">
        <Do className="btn main" run={() => crew.goOnline()}>
          Go online
        </Do>
      </div>
    </div>
  );
}
