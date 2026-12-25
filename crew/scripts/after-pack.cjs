// Without a paid Apple certificate the packed Mac app keeps a signature that no longer matches its
// files, and other Macs call it "damaged". A local signature makes it valid again; people then only
// confirm once that they want to open an app from an unknown developer.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

exports.default = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin' || process.platform !== 'darwin') return;
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: ['ignore', 'ignore', 'pipe'] });
};
