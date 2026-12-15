import { describe, expect, it } from 'vitest';
import { auditEvents, users } from '../src/db/schema';
import { pruneAuditEvents } from '../src/lib/audit';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();

async function registered() {
  const c = await t.client();
  await c.post('/api/auth/register', validUser);
  return c;
}

describe('conta', () => {
  it('exige login', async () => {
    const res = await (await t.client()).get('/api/account/sessions');
    expect(res.statusCode).toBe(401);
  });

  it('atualiza o nome', async () => {
    const c = await registered();
    const res = await c.patch('/api/account/profile', { name: '  Maria S. Lima ' });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.name).toBe('Maria S. Lima');
  });

  it('troca a senha exigindo a atual e encerra as outras sessões', async () => {
    const c = await registered();
    const other = await t.client();
    await other.post('/api/auth/login', { email: validUser.email, password: validUser.password });

    const wrong = await c.post('/api/account/password', { currentPassword: 'errada', newPassword: 'nova-senha-forte-9' });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fields.currentPassword).toBeDefined();

    const ok = await c.post('/api/account/password', {
      currentPassword: validUser.password,
      newPassword: 'nova-senha-forte-9',
    });
    expect(ok.statusCode).toBe(204);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
    expect((await other.get('/api/auth/me')).statusCode).toBe(401);
    expect(t.mailer.lastTo(validUser.email)?.subject).toMatch(/senha do Zelo foi alterada/);
  });

  it('lista sessões e encerra uma de outro dispositivo', async () => {
    const c = await registered();
    const phone = await t.client();
    await phone.post(
      '/api/auth/login',
      { email: validUser.email, password: validUser.password },
      { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Version/18.0 Safari/604.1' },
    );

    const list = await c.get('/api/account/sessions');
    const items = list.json().sessions as { id: string; current: boolean; device: string }[];
    expect(items).toHaveLength(2);
    const phoneSession = items.find((s) => !s.current)!;
    expect(phoneSession.device).toBe('Safari no iOS');

    expect((await c.delete(`/api/account/sessions/${phoneSession.id}`)).statusCode).toBe(204);
    expect((await phone.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('não deixa encerrar sessão de outra pessoa', async () => {
    const maria = await registered();
    const joao = await t.client();
    await joao.post('/api/auth/register', { ...validUser, email: 'joao@exemplo.com', name: 'João' });
    const joaoSession = (await joao.get('/api/account/sessions')).json().sessions[0].id;

    expect((await maria.delete(`/api/account/sessions/${joaoSession}`)).statusCode).toBe(404);
    expect((await joao.get('/api/auth/me')).statusCode).toBe(200);
  });

  it('exclui a conta e todos os dados, mantendo a auditoria anonimizada', async () => {
    const c = await registered();
    // Um login falho deixa o e-mail tentado na trilha (para o limite de tentativas).
    const other = await t.client();
    await other.post('/api/auth/login', { email: validUser.email, password: 'senha-errada-123' });
    expect((await c.post('/api/account/delete', { password: 'errada' })).statusCode).toBe(400);

    const res = await c.post('/api/account/delete', { password: validUser.password });
    expect(res.statusCode).toBe(204);
    expect(await t.db.select().from(users)).toHaveLength(0);
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);

    const events = await t.db.select().from(auditEvents);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.userId === null)).toBe(true);
    // Nada que leve à pessoa: sem IP, navegador ou e-mail.
    expect(events.every((e) => e.ip === null && e.userAgent === null)).toBe(true);
    expect(events.some((e) => e.subject === validUser.email)).toBe(false);
  });

  it('a trilha de auditoria respeita os prazos de retenção', async () => {
    await registered();
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000);
    await t.db.insert(auditEvents).values([
      { action: 'login_failed', subject: 'x@exemplo.com', ip: '10.0.0.1', createdAt: old },
      { action: 'login', ip: '10.0.0.2', userAgent: 'Firefox', createdAt: old },
    ]);
    await pruneAuditEvents(t.db);
    const events = await t.db.select().from(auditEvents);
    expect(events.some((e) => e.action === 'login_failed' && e.subject === 'x@exemplo.com')).toBe(false);
    const oldLogin = events.find((e) => e.action === 'login' && e.createdAt.getTime() === old.getTime());
    expect(oldLogin).toMatchObject({ ip: null, userAgent: null });
    // Eventos recentes mantêm o IP.
    expect(events.some((e) => e.action === 'register' && e.ip !== null)).toBe(true);
  });
});
