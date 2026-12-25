// Starting points for a new worker. A type only fills in the form: role, instructions and a
// suggested effort. Everything can be changed afterwards. No Node in here; the window uses it.
export interface WorkerType {
  id: string;
  title: string;
  about: string;
  /** The Captain and the scheduler match this with the role of a task. */
  role: string;
  effort: 'low' | 'medium' | 'high';
  instructions: string;
  /** Commands it needs. "none" for types that only write. */
  commands?: 'none' | 'dev';
}

export const WORKER_TYPES: WorkerType[] = [
  { id: 'builder', title: 'Builder', about: 'Any kind of code', role: 'builder', effort: 'medium', instructions: 'Read the code around your task first and follow its style. Keep changes small. Run the build or the tests before you finish.' },
  { id: 'frontend', title: 'Frontend', about: 'Screens, forms and styles', role: 'frontend', effort: 'medium', instructions: 'Build screens that work with the keyboard and on a phone. Show loading, empty and error states. Take data only from the functions named in the contracts.' },
  { id: 'backend', title: 'Backend', about: 'APIs, data and logic', role: 'backend', effort: 'medium', instructions: 'Check every input at the border and give clear errors. Never put a secret in the code. Write one short test for each function other tasks use.' },
  { id: 'tester', title: 'Tester', about: 'Runs it, finds and fixes faults', role: 'tester', effort: 'medium', instructions: 'Run the project as a user would and write tests for what matters most. When something fails, find the cause and fix it inside your files, or tell the worker who owns the file.' },
  { id: 'reviewer', title: 'Reviewer', about: 'Checks finished work', role: 'reviewer', effort: 'high', instructions: 'Read what the others built and compare it with the contracts. Look for bugs, missing cases and unsafe code. Write findings in your notes, most serious first, with file and line.' },
  { id: 'designer', title: 'Designer', about: 'Look, layout and wording', role: 'designer', effort: 'medium', commands: 'none', instructions: 'Choose one clear visual idea and use it everywhere: a few colors, one type scale, even spacing. Keep text readable, with enough contrast. Write short, plain labels.' },
  { id: 'writer', title: 'Writer', about: 'README, guides and demo text', role: 'writer', effort: 'low', commands: 'none', instructions: 'Write for someone who sees the project for the first time. Describe only what the code really does; read it before you write. Short sentences, working commands.' },
  { id: 'researcher', title: 'Researcher', about: 'Looks things up before others build', role: 'researcher', effort: 'high', instructions: 'Find out how something is done today, from official documentation. Write down what to use, the exact versions and a small example, with links. Do not build the feature itself.' },
];

/** A short random id for a worker, made in the window. */
export const newWorkerId = () => Math.random().toString(36).slice(2, 8).padEnd(6, 'x');
