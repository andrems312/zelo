// Empacota a API num único arquivo, incluindo os pacotes internos (@zelo/*),
// e deixa as dependências de terceiros como externas (instaladas via npm/pnpm).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((name) => !name.startsWith('@zelo/'));

await build({
  entryPoints: ['src/server.ts', 'src/db/migrate.ts', 'src/tools/backup.ts', 'src/tools/demo.ts'],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  external,
  logLevel: 'info',
});
