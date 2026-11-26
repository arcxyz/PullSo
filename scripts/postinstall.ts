// Runs after `npm install` / `npm ci` at the repository root.
// 1. Installs the plugin's runtime dependencies from plugin/package-lock.json, exactly as
//    Claude Code does when it installs the plugin (without install scripts).
// 2. Links test/node_modules to plugin/node_modules, so tests import those same packages
//    (one copy, the versions users get) while dev tools come from the root node_modules.
import { execFileSync } from 'node:child_process';
import { lstatSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: join(root, 'plugin'), stdio: 'inherit', shell: process.platform === 'win32' });

const link = join(root, 'test', 'node_modules');
try {
  if (lstatSync(link).isSymbolicLink()) rmSync(link);
} catch {
  // No link yet.
}
// A junction (absolute path) on Windows needs no admin rights; elsewhere a relative link.
symlinkSync(process.platform === 'win32' ? join(root, 'plugin', 'node_modules') : join('..', 'plugin', 'node_modules'), link, 'junction');
