// Prints (and optionally writes) the deterministic delivery-scenario report:
//   16^3 solid box -> checkerboard face -> through-hole -> edge-touching box.
// Usage:
//   npx vite-node scripts/delivery-scenario.ts            (print to stdout)
//   npx vite-node scripts/delivery-scenario.ts --write    (also write verification/delivery-scenario.txt)

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatDeliveryScenario, runDeliveryScenario } from '../src/core/deliveryscenario';

const report = runDeliveryScenario();
const text = `${formatDeliveryScenario(report)}\n`;
process.stdout.write(text);

if (process.argv.includes('--write')) {
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = join(here, '..', 'verification');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'delivery-scenario.txt'), text, 'utf8');
  console.error('written: verification/delivery-scenario.txt');
}
