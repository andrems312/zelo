import { rmSync } from 'node:fs';
import { OUTBOX_DIR } from '../playwright.config';

export default function globalSetup() {
  rmSync(OUTBOX_DIR, { recursive: true, force: true });
}
