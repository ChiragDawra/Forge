// Draws the app icon: bricks from two laptops, held together by one on top.
//   npm run icon      writes build/icon.png, which electron-builder turns into every format
const { app, BrowserWindow } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const S = 118; // one stud, in pixels
const at = (x, y, z) => [(x - y) * S * 0.866, (x + y) * S * 0.5 - z * S];
const poly = (points, fill) => `<polygon points="${points.map((p) => at(...p).map((n) => n.toFixed(1)).join(',')).join(' ')}" fill="${fill}"/>`;

/** A brick with studs. Colors: top, right side, left side, stud side, stud top. */
function brick(x, y, z, w, d, [top, right, left, stud, cap]) {
  const h = 1.15;
  const t = z + h;
  let s = poly([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, t], [x + w, y, t]], right);
  s += poly([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, t], [x, y + d, t]], left);
  s += poly([[x, y, t], [x + w, y, t], [x + w, y + d, t], [x, y + d, t]], top);
  for (let i = 0; i < w; i++)
    for (let j = 0; j < d; j++) {
      const [cx, cy] = at(x + i + 0.5, y + j + 0.5, t);
      const [rx, ry, up] = [S * 0.37, S * 0.215, S * 0.24];
      s += `<path d="M${cx - rx} ${cy - up} V${cy} A${rx} ${ry} 0 0 0 ${cx + rx} ${cy} V${cy - up} Z" fill="${stud}"/><ellipse cx="${cx}" cy="${cy - up}" rx="${rx}" ry="${ry}" fill="${cap}"/>`;
    }
  return s;
}

const BLUE = ['#4F86F0', '#3565C9', '#274EA3', '#2F5DBC', '#6F9FFF'];
const ORANGE = ['#F0924A', '#CC7030', '#A95A24', '#BD672B', '#FFAB6B'];
const YELLOW = ['#F7CB3F', '#D9A81F', '#B58A14', '#CB9C1A', '#FFDD6E'];

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2B5A50"/><stop offset="1" stop-color="#183630"/></linearGradient></defs>
  <rect x="100" y="100" width="824" height="824" rx="186" fill="url(#g)"/>
  <g transform="translate(512 580)">
    ${poly([[-1.85, -0.85, 0], [2.25, -0.85, 0], [2.25, 1.25, 0], [-1.85, 1.25, 0]], 'rgba(0,0,0,.28)')}
    ${brick(-2, -1, 0, 2, 2, BLUE)}${brick(0, -1, 0, 2, 2, ORANGE)}${brick(-1, -1, 1.15, 2, 2, YELLOW)}
  </g>
</svg>`;

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false });
  await win.loadURL('data:text/html,<canvas id="c" width="1024" height="1024"></canvas>');
  const png = await win.webContents.executeJavaScript(`new Promise((ok, no) => {
    const i = new Image();
    i.onload = () => { const c = document.getElementById('c'); c.getContext('2d').drawImage(i, 0, 0); ok(c.toDataURL('image/png')); };
    i.onerror = () => no(new Error('the drawing did not load'));
    i.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)};
  })`);
  const dir = join(__dirname, '..', 'build');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'icon.png'), Buffer.from(png.split(',')[1], 'base64'));
  app.quit();
}).catch((e) => (console.error(e), app.exit(1)));
