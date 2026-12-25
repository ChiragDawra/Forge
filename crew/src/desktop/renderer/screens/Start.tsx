// First screen: what this laptop has, and the ways into a team.
import { useState } from 'react';
import type { ProviderId } from '../../../core/protocol.js';
import { PROVIDER_NAMES } from '../../../core/providers.js';
import type { Boot } from '../../api.js';
import { crew, inApp } from '../bridge.js';
import { attempt, set, watchDemo } from '../store.js';
import { clock, Copy, Do, Provider } from '../ui.js';

export const INSTALL: Partial<Record<ProviderId, { how: string; command?: string; link: string }>> = {
  claude: { how: 'Uses a Claude plan. Run claude once to sign in.', command: 'npm install -g @anthropic-ai/claude-code', link: 'https://code.claude.com/docs' },
  codex: { how: 'Uses a ChatGPT plan. Run codex once to sign in.', command: 'npm install -g @openai/codex', link: 'https://developers.openai.com/codex/cli' },
  antigravity: { how: 'Uses a Google account. Run agy once to sign in.', link: 'https://antigravity.google' },
  gemini: { how: 'Uses a Google account. Run gemini once to sign in.', command: 'npm install -g @google/gemini-cli', link: 'https://github.com/google-gemini/gemini-cli' },
  opencode: { how: 'Has free models that need no account.', command: 'npm install -g opencode-ai', link: 'https://opencode.ai/docs' },
};

const when = (at: number) => (Date.now() - at < 86_400_000 && new Date(at).getDate() === new Date().getDate() ? `today at ${clock(at)}` : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' }));

export function Start({ boot }: { boot: Boot }) {
  const { profile, found, teams } = boot;
  const [name, setName] = useState(profile.name);
  const [open, setOpen] = useState<ProviderId | null>(null);
  const missing = (Object.keys(INSTALL) as ProviderId[]).filter((id) => !found.some((f) => f.id === id));
  const on = found.filter((f) => !profile.off?.includes(f.id));
  const saveName = () => name.trim() && name.trim() !== profile.name && void attempt(() => crew.saveProfile({ ...profile, name }));

  return (
    <main className="start">
      <div className="paper intro">
        <h1>Forge Crew</h1>
        <p>One goal, every laptop's AI tools, one shared plan.</p>

        {teams.length > 0 && (
          <section className="recent">
            {teams.slice(0, 3).map((t, i) => (
              <div key={t.team} className="recentrow">
                <Do className={i ? 'btn' : 'btn main'} run={() => crew.open(t.team)}>
                  Return to {t.name}
                </Do>
                <small>
                  {t.host ? 'Main laptop' : 'Member'}, {when(t.usedAt)}
                </small>
                <Do className="btn quiet small" run={async () => set({ boot: await crew.forget(t.team) })} title={`Remove ${t.name} from this list. The repository stays.`}>
                  Remove
                </Do>
              </div>
            ))}
          </section>
        )}

        <nav className="ways">
          <button className={`way${teams.length ? '' : ' first'}`} onClick={() => set({ screen: 'create' })}>
            <b>Create a team</b>
            <span>Your laptop becomes the main one. Others join with a link.</span>
          </button>
          <button className="way" onClick={() => set({ screen: 'join' })}>
            <b>Join a team</b>
            <span>With an invite link or a team code.</span>
          </button>
          <Do className="way" run={() => crew.practice()}>
            <b>Practice run</b>
            <span>The real app with pretend agents on this laptop. Costs no tokens.</span>
          </Do>
          <button className="way" onClick={watchDemo}>
            <b>Watch the demo</b>
            <span>Four laptops build an app, and one of them drops out.</span>
          </button>
        </nav>
      </div>

      <section className="paper laptop" aria-label="This laptop">
        <h2>This laptop</h2>
        <label className="field">
          <span>Your name</span>
          <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={saveName} onKeyDown={(e) => e.key === 'Enter' && saveName()} />
        </label>

        {!boot.git && <p className="note bad">Git is not installed. Get it from git-scm.com, then press Check again.</p>}
        {boot.looking && found.length === 0 && <p className="note">Looking for AI tools on this laptop.</p>}
        {!boot.looking && on.length === 0 && <p className="note bad">No AI tool found on this laptop. Install one, sign in once, then press Check again.</p>}

        <ul className="tools">
          {found.map((f) => {
            const off = profile.off?.includes(f.id);
            return (
              <li key={f.id} className={off ? 'dim' : ''}>
                <Provider id={f.id} />
                <small>{off ? 'Switched off' : f.version}</small>
              </li>
            );
          })}
          {!boot.looking && missing.map((id) => {
            const how = INSTALL[id]!;
            return (
              <li key={id} className="dim">
                <Provider id={id} />
                <button className="btn quiet small" aria-expanded={open === id} onClick={() => setOpen(open === id ? null : id)}>
                  {open === id ? 'Hide' : 'Install'}
                </button>
                {open === id && (
                  <div className="how">
                    <p>{how.how}</p>
                    {how.command && (
                      <p className="cmd">
                        <code>{how.command}</code>
                        <Copy text={how.command} />
                      </p>
                    )}
                    <button className="btn quiet small" onClick={() => void crew.openLink(how.link)}>
                      Open the {PROVIDER_NAMES[id]} page
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {boot.keys.length > 0 && profile.preferSubscription !== false && <p className="note">{boot.keys.join(', ')} {boot.keys.length > 1 ? 'are' : 'is'} set here. The app leaves {boot.keys.length > 1 ? 'them' : 'it'} out, so your sign-ins are used and no API bill is made.</p>}
        <div className="row">
          <Do run={async () => set({ boot: await crew.detect() })}>Check again</Do>
          <button className="btn" onClick={() => set({ toolbox: 'laptop' })}>
            Toolbox
          </button>
        </div>
        {!inApp && <p className="note">This is the window in a browser. Everything here is the demo team.</p>}
      </section>
    </main>
  );
}
