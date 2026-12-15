import { runMigrations } from '../src/db/migrator';

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://zelo:zelo@localhost:5432/zelo_test';

export default async function setup() {
  await runMigrations(TEST_DATABASE_URL);
}
