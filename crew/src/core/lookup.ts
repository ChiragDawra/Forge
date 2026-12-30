// Finding a Cloudflare tunnel name that is only a few minutes old.
import { lookup as systemLookup } from 'node:dns';
import { Resolver } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';

/** Asks for the addresses of a name. An empty list, ENOTFOUND or ENODATA mean "not yet"; other errors mean nobody answered. */
export type Ask = (host: string) => Promise<string[]>;

/**
 * Cloudflare's own name servers know a new name first. Any other server that is asked too early
 * remembers for a minute that there is no such name, and a laptop may remember it for longer.
 */
export function askOwners(): Ask {
  const by = (servers: string[]) => {
    const dns = new Resolver({ timeout: 1500, tries: 1 });
    dns.setServers(servers);
    return dns;
  };
  let owners: Resolver | undefined;
  return async (host) => {
    if (!owners) {
      const open = by(['1.1.1.1', '8.8.8.8']);
      owners = by((await Promise.all((await open.resolveNs('trycloudflare.com')).map((n) => open.resolve4(n)))).flat());
    }
    return owners.resolve4(host);
  };
}

/** For networks that answer name questions themselves or let none out. */
export const askHttps: Ask = async (host) => {
  const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(4000) });
  const { Answer = [] } = (await r.json()) as { Answer?: { type: number; data: string }[] };
  return Answer.filter((a) => a.type === 1).map((a) => a.data);
};

const addressesOf: Ask = (host) =>
  askOwners()(host)
    .catch(() => askHttps(host))
    .catch(() => []);

/**
 * How a socket turns a name into addresses. A laptop, or the router in front of it, may not know a new tunnel
 * name although it works already, so for those names Cloudflare is asked when the system says no.
 */
export const lookupWith =
  (system: typeof systemLookup = systemLookup, ask: Ask = addressesOf): LookupFunction =>
  (host, options, done) => {
    system(host, options, (err, address, family) => {
      if (!err || !host.endsWith('.trycloudflare.com')) return done(err, address, family);
      void ask(host).then((ips) => {
        if (!ips.length) return done(err, address, family);
        if (options.all) done(null, ips.map((ip) => ({ address: ip, family: 4 })));
        else done(null, ips[0], 4);
      });
    });
  };

export const lookup = lookupWith();
