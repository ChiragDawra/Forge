// Output recorded from real runs of each CLI (Claude Code 2.1.358, Antigravity 1.6.4,
// OpenCode 1.18.25), shortened, with ids and paths replaced. Codex and Gemini CLI were not
// installed when this was recorded, so their lines follow the documentation.
const lines = (...o: object[]) => o.map((x) => JSON.stringify(x)).join('\n') + '\n';

export const CWD = '/work/tree';

export const CLAUDE = lines(
  { type: 'system', subtype: 'init', cwd: CWD, tools: ['Bash', 'Edit', 'Read'] },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: "printf 'hi' > hi.txt && cat hi.txt", description: 'Create hi.txt' } }] } },
  { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1798147200, rateLimitType: 'five_hour' } },
  { type: 'user', message: { role: 'user', content: [{ tool_use_id: 't1', type: 'tool_result', content: 'hi', is_error: false }] } },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Created `hi.txt`.' }] } },
  { duration_api_ms: 3779, usage: { input_tokens: 4, cache_creation_input_tokens: 9184, cache_read_input_tokens: 54828, output_tokens: 170 }, is_error: false, subtype: 'success', result: 'Created `hi.txt`.\n\nDone.', type: 'result' },
  { type: 'system', subtype: 'task_summary', detail: null },
);

export const AGY = lines(
  { event: 'init', init: { cwd: CWD, tools: ['write_file'] } },
  { event: 'step_update', step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' } },
  { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: `${CWD}/hi.txt` } } } },
  { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'write_file', tool_info: { name: 'write_file', parameters: { Path: `${CWD}/hi.txt` } } } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Created hi.' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'txt.' } },
  { event: 'step_update', step_update: { step_index: 3, state: 'DONE', step_type: 'agent_response', text_delta: '\n' } },
  { event: 'result', result: { status: 'SUCCESS', response: 'Created hi.txt.\n', num_turns: 1, usage: { input_tokens: 23074, output_tokens: 232, cache_read_tokens: 18485 } } },
);

export const OPENCODE = lines(
  { type: 'step_start', part: { type: 'step-start' } },
  { type: 'tool_use', part: { type: 'tool', tool: 'write', state: { status: 'completed', input: { content: 'hi', filePath: `${CWD}/hello.txt` } } } },
  { type: 'step_finish', part: { type: 'step-finish', reason: 'tool-calls', tokens: { input: 19907, output: 41, reasoning: 38, cache: { write: 0, read: 0 } } } },
  { type: 'tool_use', part: { type: 'tool', tool: 'bash', state: { status: 'completed', input: { command: 'cat hello.txt' } } } },
  { type: 'step_finish', part: { type: 'step-finish', reason: 'tool-calls', tokens: { input: 290, output: 15, reasoning: 0, cache: { write: 0, read: 19712 } } } },
  { type: 'text', part: { type: 'text', text: 'done' } },
  { type: 'step_finish', part: { type: 'step-finish', reason: 'stop', tokens: { input: 61, output: 3, reasoning: 0, cache: { write: 0, read: 19968 } } } },
);

export const CODEX = lines(
  { type: 'thread.started', thread_id: 'x' },
  { type: 'turn.started' },
  { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'bash -lc ls' } },
  { type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: `${CWD}/a.js`, kind: 'add' }] } },
  { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Added a.js.' } },
  { type: 'turn.completed', usage: { input_tokens: 24763, cached_input_tokens: 24448, output_tokens: 122 } },
);

export const GEMINI = lines(
  { type: 'init', session_id: 'x', model: 'auto' },
  { type: 'tool_use', tool_name: 'write_file', tool_id: 't', parameters: { file_path: `${CWD}/a.js` } },
  { type: 'message', role: 'assistant', content: 'Added ', delta: true },
  { type: 'message', role: 'assistant', content: 'a.js.', delta: true },
  { type: 'result', status: 'success', stats: { input_tokens: 100, output_tokens: 20 } },
);
