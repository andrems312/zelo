// CLI: aplica as migrações pendentes no banco de DATABASE_URL.
import { loadConfig } from '../config';
import { runMigrations } from './migrator';

const config = loadConfig();
await runMigrations(config.DATABASE_URL);
console.log('Migrações aplicadas.');
