import { afterAll, describe, expect, it } from 'vitest';
import { CSRF_HEADER, CSRF_HEADER_VALUE, defaultFeatures, todayIn } from '@zelo/shared';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db/client';
import { MemoryMailer } from '../src/lib/mailer';
import { LocalStorage } from '../src/lib/storage';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sealPendingRecords } from '../src/modules/records/seal';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

/** Rotas que qualquer pessoa pode chamar sem login. */
const PUBLIC = new Set([
  'GET /api/health',
  'POST /api/auth/register',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'GET /api/auth/session',
  'POST /api/auth/verify-email',
  'POST /api/auth/forgot-password',
  'POST /api/auth/reset-password',
  'GET /api/invites/preview',
  // Prévia do convite da equipe da administradora: só com o token (organizations.test).
  'GET /api/organization-invites/preview',
  // Pré-cadastro de edifício: prévia e recusa só com o token do e-mail (building-drafts.test).
  'GET /api/building-invites/preview',
  'POST /api/building-invites/decline',
  // Recusar pelo link do e-mail, com ou sem conta: só com o token (sharing.test).
  'POST /api/invites/decline',
  'GET /api/public/dossiers/:code',
  // Só serve arquivos que o dono liberou e que continuam iguais aos da emissão (sharing.test).
  'GET /api/public/dossiers/:code/files/:fileId',
  // Agenda assinada: só com o link secreto, que só a própria pessoa gera (calendar.test).
  'GET /api/public/calendar/:token',
]);

/** Rotas que só mexem nos dados da própria conta: não há recurso alheio para testar. */
const SELF_ONLY = /^\/api\/(auth|account|notifications|onboarding|agenda|overview)\b|^\/api\/properties$|^\/api\/invites\/accept$/;

async function collectRoutes() {
  const routes: { method: string; url: string }[] = [];
  const storageDir = mkdtempSync(path.join(tmpdir(), 'zelo-routes-'));
  const { db, sql } = createDb(process.env.TEST_DATABASE_URL ?? 'postgres://zelo:zelo@localhost:5432/zelo_test');
  const app = await buildApp({
    config: loadConfig({ NODE_ENV: 'test', APP_URL: 'http://localhost:5173' }),
    db,
    mailer: new MemoryMailer(),
    storage: new LocalStorage(storageDir),
    rateLimit: false,
    onRoute: (r) => {
      for (const m of [r.method].flat()) {
        if (m !== 'HEAD' && r.url.startsWith('/api/') && !r.url.includes('*')) routes.push({ method: m, url: r.url });
      }
    },
  });
  await app.ready();
  await app.close();
  await sql.end();
  rmSync(storageDir, { recursive: true, force: true });
  return routes;
}

describe('matriz de autorização', async () => {
  const routes = await collectRoutes();
  afterAll(() => undefined);

  it('encontrou as rotas da API', () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  it('sem login, só as rotas públicas respondem', async () => {
    const anon = await t.client();
    const leaks: string[] = [];
    for (const r of routes) {
      const key = `${r.method} ${r.url}`;
      if (PUBLIC.has(key)) continue;
      const url = r.url.replace(/:[A-Za-z]+/g, '00000000-0000-4000-8000-000000000000');
      const res = await (r.method === 'GET' ? anon.get(url) : anon[r.method.toLowerCase() as 'post' | 'patch' | 'put' | 'delete'](url));
      // O login é conferido antes de qualquer validação ou leitura do corpo.
      if (res.statusCode !== 401) leaks.push(`${key} → ${res.statusCode}`);
    }
    expect(leaks).toEqual([]);
  });

  it('um estranho logado nunca alcança nem descobre recursos de outro imóvel', async () => {
    // A dona monta um imóvel com um pouco de tudo.
    const owner = await t.client();
    await owner.post('/api/auth/register', validUser);
    const ownerId = (await owner.get('/api/auth/me')).json().user.id;
    const propertyId = (await owner.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
      .property.id;
    const taskId = (await owner.get(`/api/properties/${propertyId}/tasks`)).json().tasks[0].id;
    const recordId = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Serviço', category: 'other', performedOn: today })
    ).json().record.id;
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
    const attachmentId = (await owner.upload(`/api/properties/${propertyId}/attachments?recordId=${recordId}`, jpeg, 'f.jpg')).json()
      .attachment.id;
    const equipmentId = (await owner.post(`/api/properties/${propertyId}/equipment`, { name: 'Ar', category: 'climate' })).json()
      .equipment.id;
    const providerId = (await owner.post(`/api/properties/${propertyId}/providers`, { name: 'João' })).json().provider.id;
    const documentId = (await owner.post(`/api/properties/${propertyId}/documents`, { type: 'deed', title: 'Escritura' })).json()
      .document.id;
    const issueId = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Vazamento' })).json().issue.id;
    const roomId = (await owner.post(`/api/properties/${propertyId}/rooms`, { name: 'Cozinha', kind: 'kitchen' })).json().room.id;
    const expenseId = (
      await owner.post(`/api/properties/${propertyId}/expenses`, { title: 'IPTU', category: 'tax', amountCents: 100, dueOn: '2030-01-10' })
    ).json().expense.id;
    const recurringId = (
      await owner.post(`/api/properties/${propertyId}/recurring-expenses`, {
        title: 'Condomínio',
        category: 'condo',
        amountCents: 100,
        intervalMonths: 1,
        firstDueOn: '2030-01-10',
      })
    ).json().recurring.id;
    const policyId = (
      await owner.post(`/api/properties/${propertyId}/policies`, { insurer: 'Seguradora', startsOn: '2030-01-01', endsOn: '2030-12-31' })
    ).json().policy.id;
    const claimId = (await owner.post(`/api/properties/${propertyId}/claims`, { policyId })).json().claim.id;
    const renovationId = (await owner.post(`/api/properties/${propertyId}/renovations`, { title: 'Reforma' })).json().renovation.id;
    const leaseId = (
      await owner.post(`/api/properties/${propertyId}/leases`, { tenantName: 'Lia', startsOn: '2030-01-01', firstDueOn: '2030-01-05', rentCents: 100 })
    ).json().lease.id;
    const inspection = (await owner.post(`/api/properties/${propertyId}/inspections`, { kind: 'move_in', leaseId, performedOn: today })).json()
      .inspection;
    await sealPendingRecords(t.db, 0);
    const dossierId = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier.id;
    const batch = (
      await owner.upload(`/api/properties/${propertyId}/imports?source=csv&target=expense`, new TextEncoder().encode('Data;Descrição;Valor\n01/01/2026;Luz;10,00'), 'a.csv')
    ).json().batch;
    const warrantyId = (
      await owner.post(`/api/properties/${propertyId}/warranties`, { system: 'waterproofing', title: 'Impermeabilização', startsOn: today, months: 60 })
    ).json().warranty.id;
    const buildingId = (await owner.post('/api/properties', { name: 'Prédio', kind: 'building', features: [] })).json().property.id;
    const unitRowId = (await owner.post(`/api/properties/${buildingId}/units`, { units: [{ label: 'Apto 11' }] })).json().units[0].id;
    const meetingId = (await owner.post(`/api/properties/${buildingId}/meetings`, { heldOn: '2026-01-10', title: 'Assembleia geral' })).json()
      .meeting.id;
    const inviteId = (await owner.post(`/api/properties/${propertyId}/invites`, { email: 'x@exemplo.com', role: 'viewer' })).json()
      .invite.id;
    const org = (await owner.post('/api/organizations', { name: 'Administradora' })).json().organization;
    const orgInviteId = (await owner.post(`/api/organizations/${org.id}/invites`, { email: 'y@exemplo.com', role: 'manager' })).json().invite.id;
    const managementId = (await owner.post(`/api/properties/${buildingId}/administration`, { code: org.connectCode })).json().administration
      .current.id;
    const draftId = (
      await owner.post(`/api/organizations/${org.id}/building-drafts`, {
        data: { name: 'Edifício Pré' },
        managerName: 'Síndica',
        managerEmail: 'sindica@exemplo.com',
      })
    ).json().draft.id;

    const ids: Record<string, string> = {
      properties: propertyId,
      tasks: taskId,
      records: recordId,
      attachments: attachmentId,
      equipment: equipmentId,
      providers: providerId,
      documents: documentId,
      issues: issueId,
      rooms: roomId,
      expenses: expenseId,
      'recurring-expenses': recurringId,
      policies: policyId,
      claims: claimId,
      renovations: renovationId,
      leases: leaseId,
      inspections: inspection.id,
      'inspection-items': inspection.items[0].id,
      dossiers: dossierId,
      invites: inviteId,
      imports: batch.id,
      'import-rows': batch.rows[0].id,
      warranties: warrantyId,
      'building-units': unitRowId,
      meetings: meetingId,
      organizations: org.id,
      'organization-invites': orgInviteId,
      'building-managements': managementId,
      'building-drafts': draftId,
    };

    const stranger = await t.client();
    await stranger.post('/api/auth/register', { ...validUser, email: 'estranho@exemplo.com' });

    const leaks: string[] = [];
    let checked = 0;
    for (const r of routes) {
      const key = `${r.method} ${r.url}`;
      if (PUBLIC.has(key) || SELF_ONLY.test(r.url) || !r.url.includes(':')) continue;
      const resource = r.url.split('/')[2]!;
      const id = ids[resource];
      if (!id) {
        leaks.push(`${key}: rota com parâmetro sem recurso de teste — inclua-a neste teste`);
        continue;
      }
      const url = r.url.replace(':id', id).replace(':userId', ownerId);
      const res = await (r.method === 'GET'
        ? stranger.get(url)
        : stranger[r.method.toLowerCase() as 'post' | 'patch' | 'put' | 'delete'](url));
      checked++;
      // 404 (ou 400 da validação) é a única resposta aceitável: 403 revelaria que o recurso existe.
      if (![400, 404].includes(res.statusCode)) leaks.push(`${key} → ${res.statusCode}`);
    }
    expect(leaks).toEqual([]);
    expect(checked).toBeGreaterThan(25);

    // E nada mudou para a dona.
    expect((await owner.get(`/api/records/${recordId}`)).statusCode).toBe(200);
    expect((await owner.get(`/api/attachments/${attachmentId}`)).statusCode).toBe(200);
    expect((await owner.get(`/api/properties/${propertyId}/members`)).json().members).toHaveLength(1);
  });
});

describe('proteções gerais', () => {
  it('sem o cabeçalho anti-CSRF ou com origem estranha, nada é alterado', async () => {
    const app = await t.appPromise;
    const noHeader = await app.inject({ method: 'POST', url: '/api/auth/register', payload: validUser });
    expect(noHeader.statusCode).toBe(403);
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: validUser,
      headers: { [CSRF_HEADER]: CSRF_HEADER_VALUE, origin: 'https://site-malicioso.com' },
    });
    expect(badOrigin.statusCode).toBe(403);
  });

  it('respostas da API trazem os cabeçalhos de segurança', async () => {
    const res = await (await t.appPromise).inject({ method: 'GET', url: '/api/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('mensagens de erro não vazam detalhes internos', async () => {
    const c = await t.client();
    const res = await c.get('/api/properties/nao-e-um-uuid');
    expect(res.statusCode).toBe(401);
    await c.post('/api/auth/register', validUser);
    const bad = await c.get('/api/properties/nao-e-um-uuid');
    expect(bad.statusCode).toBe(404);
    expect(bad.body).not.toMatch(/stack|postgres|drizzle|at \//i);
  });

  it('primeiros passos refletem o que a pessoa fez e podem ser dispensados', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    let s = (await c.get('/api/onboarding')).json().onboarding;
    expect(s).toMatchObject({ propertyId: null, dismissed: false });
    expect(Object.values(s.done).every((v) => v === false)).toBe(true);

    const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: [] })).json().property.id;
    await c.post(`/api/properties/${propertyId}/records`, { title: 'Serviço', category: 'other', performedOn: today });
    await c.post(`/api/properties/${propertyId}/invites`, { email: 'b@exemplo.com', role: 'viewer' });
    const verifyToken = tokenFromEmail(t.mailer.outbox[0]!.text);
    await c.post('/api/auth/verify-email', { token: verifyToken });

    s = (await c.get('/api/onboarding')).json().onboarding;
    expect(s.propertyId).toBe(propertyId);
    expect(s.track).toBe('home');
    expect(s.done).toMatchObject({
      property: true,
      email: true,
      document: false,
      record: true,
      equipment: false,
      share: true,
      dossier: false,
    });

    expect((await c.post('/api/onboarding/dismiss')).statusCode).toBe(204);
    expect((await c.get('/api/onboarding')).json().onboarding.dismissed).toBe(true);
  });
});

describe('logs', () => {
  it('tokens e códigos na URL nunca vão para o log', async () => {
    const { redactUrl } = await import('../src/lib/log');
    expect(redactUrl('/api/invites/preview?token=abc123&x=1')).toBe('/api/invites/preview?token=[oculto]&x=1');
    expect(redactUrl('/redefinir-senha?token=segredo')).toBe('/redefinir-senha?token=[oculto]');
    expect(redactUrl('/verificar/ABCD-2345-EFGH')).toBe('/verificar/[oculto]');
    expect(redactUrl('/api/public/dossiers/ABCD2345EFGH')).toBe('/api/public/dossiers/[oculto]');
    expect(redactUrl('/api/public/calendar/segredo.ics')).toBe('/api/public/calendar/[oculto]');
    expect(redactUrl('/app/imoveis/123?aba=gastos')).toBe('/app/imoveis/123?aba=gastos');
  });
});
