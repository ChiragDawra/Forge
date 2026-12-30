// How a team gets reachable from anywhere. The main laptop keeps the relay it runs itself, for everybody on
// the same Wi-Fi, and takes a second seat at the shared meeting server (relay-worker/), which is there within
// about a second. When there is no meeting server, or it does not answer, a tunnel of its own does the job.
import type { HubLinks } from './link.js';
import type { Tunnel, TunnelEvents } from './tunnel.js';

/** The shared meeting server of this project. Empty: there is none yet, and teams go online through a tunnel. */
const MEETING = '';

export const meetingServer = (): string => process.env.CREW_MEETING ?? MEETING;

export type OnlineEvents = Omit<TunnelEvents, 'log'>;

/** A seat at the meeting server, handled like a tunnel. Short breaks heal by themselves, so they are not told. */
export function takeSeat(links: HubLinks, url: string, on: OnlineEvents, patienceMs = 20_000): Tunnel {
  const link = links.addFar(url);
  let over = false;
  let up = false;
  let timer: NodeJS.Timeout | undefined;
  const close = () => {
    over = true;
    clearTimeout(timer);
    links.dropFar(link);
  };
  const lost = (why: string) => {
    if (over) return;
    close();
    on.lost(why, false);
  };
  link.on('up', () => {
    clearTimeout(timer);
    if (over || up) return;
    up = true;
    on.online(url);
  });
  link.on('down', () => {
    clearTimeout(timer);
    timer = setTimeout(() => lost('The meeting server does not answer any more.'), patienceMs);
  });
  const started = link.open().catch((e: Error) => {
    lost('The meeting server does not answer. Check the internet connection and try again.');
    throw e;
  });
  started.catch(() => {}); // `lost` tells it too
  return { started, close };
}

/** The seat first. The tunnel joins in when that takes long, and whichever works first is used. */
export function startOnline(on: OnlineEvents, seat: (on: OnlineEvents) => Tunnel, tunnel: (on: OnlineEvents) => Tunnel, waits = { seat: 5000, again: 15_000 }): Tunnel {
  let over = false;
  let won: Tunnel | undefined;
  let first: Tunnel | undefined;
  let second: Tunnel | undefined;
  let tunnelTried = false;
  let why = '';
  let patience: NodeJS.Timeout | undefined;
  let again: NodeJS.Timeout | undefined;
  let begun = () => {};
  let fail: (e: Error) => void = () => {};
  const started = new Promise<void>((ok, no) => {
    begun = ok;
    fail = no;
  });
  started.catch(() => {});

  const stop = () => {
    over = true;
    clearTimeout(patience);
    clearTimeout(again);
  };
  const lost = (reason: string) => {
    if (over) return;
    stop();
    fail(new Error(reason));
    on.lost(reason, false);
  };
  const win = (t: Tunnel, url: string) => {
    if (over || won) return;
    won = t;
    clearTimeout(patience);
    clearTimeout(again);
    for (const other of [first, second]) if (other !== t) other?.close();
    begun();
    on.online(url);
  };

  const trySeat = () => {
    let mine: Tunnel | undefined;
    // It may answer before `seat` has returned.
    const later = (fn: () => void) => void Promise.resolve().then(fn);
    mine = first = seat({
      online: (url) => later(() => win(mine!, url)),
      lost: (reason) =>
        later(() => {
          if (over) return;
          if (won === mine) return lost(reason);
          if (won) return;
          first = undefined;
          why = reason;
          openTunnel();
          if (second) again = setTimeout(trySeat, waits.again);
          else lost(reason);
        }),
    });
  };
  const openTunnel = () => {
    if (tunnelTried || over || won) return;
    tunnelTried = true;
    clearTimeout(patience);
    const mine = tunnel({
      online: (url) => win(mine, url),
      lost: (reason, missing) => {
        if (won === mine) return lost(reason);
        second = undefined;
        // Without the program there never was a second way, so the first one is what has to be repaired.
        if (!won && !first) lost(missing ? why || reason : reason);
      },
    });
    second = mine;
    mine.started.then(begun, () => {});
  };

  patience = setTimeout(openTunnel, waits.seat);
  trySeat();
  return {
    started,
    close: () => {
      if (!over) fail(new Error('Going online was stopped.'));
      stop();
      first?.close();
      second?.close();
    },
  };
}
