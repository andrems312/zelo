import { describe, expect, it } from 'vitest';
import { setupTestApp } from './helpers';

/**
 * Regras que toda tabela nova precisa cumprir (ver docs/NOVA_ENTIDADE.md). Os testes leem o
 * esquema real do banco: uma tabela ou coluna nova que não foi pensada faz o CI falhar.
 */
const t = setupTestApp();

/** De quem é cada tabela: some com o imóvel, some com a conta, ou é do sistema. */
/** `organization`: da administradora, some com ela (docs/ADMINISTRADORAS.md). */
const TABLE_SCOPE: Record<string, 'property' | 'user' | 'organization' | 'system'> = {
  properties: 'property',
  property_members: 'property',
  property_invites: 'property',
  maintenance_tasks: 'property',
  task_completions: 'property',
  service_records: 'property',
  attachments: 'property',
  equipment: 'property',
  equipment_events: 'property',
  providers: 'property',
  expenses: 'property',
  recurring_expenses: 'property',
  budgets: 'property',
  insurance_policies: 'property',
  insurance_claims: 'property',
  claim_events: 'property',
  incomes: 'property',
  renovations: 'property',
  renovation_rooms: 'property',
  leases: 'property',
  inspections: 'property',
  inspection_items: 'property',
  rooms: 'property',
  property_documents: 'property',
  construction_warranties: 'property',
  construction_warranty_tasks: 'property',
  building_units: 'property',
  building_meetings: 'property',
  building_health_snapshots: 'property',
  building_managements: 'property',
  management_assignments: 'property',
  organizations: 'organization',
  organization_members: 'organization',
  organization_invites: 'organization',
  building_drafts: 'organization',
  document_events: 'property',
  issues: 'property',
  issue_events: 'property',
  issue_quotes: 'property',
  dossiers: 'property',
  notifications: 'user',
  users: 'user',
  sessions: 'user',
  auth_tokens: 'user',
  professional_profiles: 'user',
  import_batches: 'property',
  import_rows: 'property',
  ai_usage: 'user',
  // Ficam depois do imóvel: o registro mínimo do dossiê e a trilha de auditoria.
  dossier_receipts: 'system',
  audit_events: 'system',
  storage_deletions: 'system',
  backup_copies: 'system',
};

/** Colunas que guardam a chave de um arquivo no armazenamento, e quem cuida de apagá-lo. */
const FILE_COLUMNS: Record<string, string> = {
  'attachments.storage_key': 'lixeira, exclusão de conta e exclusão do anexo via storage_deletions',
  'dossiers.storage_key': 'lixeira e exclusão de conta via storage_deletions',
  'backup_copies.storage_key': 'rotação de backups',
};

interface ForeignKey {
  table: string;
  column: string;
  target: string;
  onDelete: string;
  nullable: boolean;
}

async function foreignKeys(): Promise<ForeignKey[]> {
  return t.sql<ForeignKey[]>`
    select c.conrelid::regclass::text as table, a.attname as column, c.confrelid::regclass::text as target,
           c.confdeltype as "onDelete", not a.attnotnull as nullable
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
}

describe('esquema do banco', () => {
  it('toda tabela tem dono declarado', async () => {
    const rows = await t.sql<{ name: string }[]>`
      select table_name as name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE'`;
    const names = rows.map((r) => r.name).filter((n) => !n.startsWith('drizzle'));
    const missing = names.filter((n) => !(n in TABLE_SCOPE));
    expect(missing, 'tabela nova: declare em TABLE_SCOPE e siga docs/NOVA_ENTIDADE.md').toEqual([]);
    const gone = Object.keys(TABLE_SCOPE).filter((n) => !names.includes(n));
    expect(gone, 'tabela removida: tire de TABLE_SCOPE').toEqual([]);
  });

  it('nenhuma chave estrangeira trava a exclusão do imóvel ou da conta', async () => {
    const fks = await foreignKeys();
    // c = cascade, n = set null. Restrict ou "no action" fariam a lixeira ou a exclusão de conta falharem.
    const blocking = fks.filter((f) => f.onDelete !== 'c' && f.onDelete !== 'n').map((f) => `${f.table}.${f.column}`);
    expect(blocking).toEqual([]);
    const notNullSetNull = fks.filter((f) => f.onDelete === 'n' && !f.nullable).map((f) => `${f.table}.${f.column}`);
    expect(notNullSetNull).toEqual([]);
  });

  it('tudo que é do imóvel some com ele, em cascata', async () => {
    const fks = (await foreignKeys()).filter((f) => f.onDelete === 'c');
    const reaches = (table: string, seen = new Set<string>()): boolean => {
      if (table === 'properties') return true;
      if (seen.has(table)) return false;
      seen.add(table);
      return fks.some((f) => f.table === table && reaches(f.target, seen));
    };
    const orphans = Object.entries(TABLE_SCOPE)
      .filter(([table, scope]) => scope === 'property' && !reaches(table))
      .map(([table]) => table);
    expect(orphans).toEqual([]);
  });

  it('tudo que é só da pessoa some com a conta, em cascata', async () => {
    const fks = (await foreignKeys()).filter((f) => f.onDelete === 'c');
    const orphans = Object.entries(TABLE_SCOPE)
      .filter(([table, scope]) => scope === 'user' && table !== 'users' && !fks.some((f) => f.table === table && f.target === 'users'))
      .map(([table]) => table);
    expect(orphans).toEqual([]);
  });

  it('tudo que é da administradora some com ela, em cascata', async () => {
    const fks = (await foreignKeys()).filter((f) => f.onDelete === 'c');
    const orphans = Object.entries(TABLE_SCOPE)
      .filter(([table, scope]) => scope === 'organization' && table !== 'organizations')
      .filter(([table]) => !fks.some((f) => f.table === table && f.target === 'organizations'))
      .map(([table]) => table);
    expect(orphans).toEqual([]);
  });

  it('toda coluna com arquivo no armazenamento tem quem apague o arquivo', async () => {
    const rows = await t.sql<{ name: string }[]>`
      select table_name || '.' || column_name as name from information_schema.columns
      where table_schema = 'public' and column_name like '%storage_key%'`;
    const unknown = rows.map((r) => r.name).filter((n) => !(n in FILE_COLUMNS));
    expect(unknown, 'arquivo novo: apague-o via storage_deletions e declare em FILE_COLUMNS').toEqual([]);
  });
});
