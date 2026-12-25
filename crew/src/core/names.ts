// Short names for workers, so people and agents can address them.
const NAMES = [
  'Bolt', 'Pixel', 'Rivet', 'Gizmo', 'Cog', 'Dash', 'Widget', 'Sprocket', 'Ember', 'Fern', 'Tango', 'Nimbus',
  'Pippin', 'Quill', 'Rune', 'Sable', 'Tinker', 'Umber', 'Vesper', 'Waffle', 'Yarrow', 'Ziggy', 'Biscuit', 'Clover',
  'Domino', 'Echo', 'Fable', 'Gadget', 'Hopper', 'Indigo', 'Juniper', 'Kite', 'Lumen', 'Mango', 'Noodle', 'Olive',
  'Acorn', 'Bramble', 'Comet', 'Dapple', 'Elm', 'Flint', 'Ginger', 'Hazel', 'Iris', 'Jasper', 'Koala', 'Lotus',
  'Maple', 'Nova', 'Otter', 'Pepper', 'Quartz', 'Raven', 'Saffron', 'Thistle', 'Ursa', 'Velvet', 'Willow', 'Yonder',
  'Zephyr', 'Almond', 'Button', 'Cedar', 'Dune', 'Fig', 'Grove', 'Heron', 'Ivory', 'Jade', 'Kelp', 'Lark',
];

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** A free name, stable for the same seed. */
export function pickName(seed: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  const start = hash(seed) % NAMES.length;
  for (let i = 0; i < NAMES.length; i++) {
    const n = NAMES[(start + i * 7) % NAMES.length];
    if (!used.has(n.toLowerCase())) return n;
  }
  for (let n = 2; ; n++) {
    const name = `${NAMES[start]} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}
