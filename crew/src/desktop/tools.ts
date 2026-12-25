// The team tools as their own small program. An AI tool starts it for each worker:
//   <app> tools.cjs mcp --repo <work tree> --box <mailbox>
import { serveCrewMcp } from '../core/mcp.js';

const value = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

serveCrewMcp(value('--repo') ?? process.cwd(), value('--box'));
