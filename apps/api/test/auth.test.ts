import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { authTokens, sessions, users } from '../src/db/schema';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();

describe('cadastro', () => {
  it('cria a conta, já autentica e envia e-mail de confirmação', async () => {
    const c = await t.client();
    const res = await c.post('/api/auth/register', validUser);
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ email: validUser.email, emailVerified: false });
    expect(c.cookie).toContain('zelo_session=');

    const me = await c.get('/api/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().user.name).toBe('Maria Souza');

    expect(t.mailer.lastTo(validUser.email)?.subject).toMatch(/Confirme seu e-mail/);
  });

  it('nunca guarda a senha em texto puro', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const user = await t.db.query.users.findFirst({ where: eq(users.email, validUser.email) });
    expect(user!.passwordHash).not.toContain(validUser.password);
    expect(user!.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('guarda só o hash do token de sessão', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const token = c.cookie.split('=')[1]!;
    const rows = await t.db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).not.toBe(token);
  });

  it('normaliza o e-mail e recusa duplicado', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const res = await (await t.client()).post('/api/auth/register', { ...validUser, email: ' MARIA@Exemplo.com ' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.fields.email).toBeDefined();
  });

  it('valida os campos e devolve erros por campo', async () => {
    const c = await t.client();
    const res = await c.post('/api/auth/register', { name: 'M', email: 'x', password: '123', acceptTerms: false });
    expect(res.statusCode).toBe(400);
    const { fields } = res.json().error;
    expect(Object.keys(fields).sort()).toEqual(['acceptTerms', 'email', 'name', 'password']);
  });
});

describe('login e logout', () => {
  it('entra com credenciais corretas e sai encerrando a sessão', async () => {
    await (await t.client()).post('/api/auth/register', validUser);
    const c = await t.client();
    const login = await c.post('/api/auth/login', { email: validUser.email, password: validUser.password });
    expect(login.statusCode).toBe(200);

    const logout = await c.post('/api/auth/logout');
    expect(logout.statusCode).toBe(204);
    expect((await c.get('/api/auth/me')).statusCode).toBe(401);
  });

  it('dá a mesma resposta para senha errada e e-mail inexistente', async () => {
    await (await t.client()).post('/api/auth/register', validUser);
    const wrongPass = await (await t.client()).post('/api/auth/login', { email: validUser.email, password: 'errada-123456' });
    const noUser = await (await t.client()).post('/api/auth/login', { email: 'ninguem@exemplo.com', password: 'qualquer-1234' });
    expect(wrongPass.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(wrongPass.json()).toEqual(noUser.json());
  });

  it('bloqueia a conta temporariamente após muitas falhas', async () => {
    await (await t.client()).post('/api/auth/register', validUser);
    const c = await t.client();
    for (let i = 0; i < 8; i++) {
      await c.post('/api/auth/login', { email: validUser.email, password: `errada-${i}-abcdef` });
    }
    const blocked = await c.post('/api/auth/login', { email: validUser.email, password: validUser.password });
    expect(blocked.statusCode).toBe(429);
  });

  it('informa a sessão sem erro para visitantes', async () => {
    const c = await t.client();
    const anon = await c.get('/api/auth/session');
    expect(anon.statusCode).toBe(200);
    expect(anon.json()).toEqual({ user: null });
    await c.post('/api/auth/register', validUser);
    expect((await c.get('/api/auth/session')).json().user.email).toBe(validUser.email);
  });

  it('recusa sessão com cookie inválido', async () => {
    const c = await t.client();
    const res = await c.get('/api/auth/me', { cookie: 'zelo_session=inventado' });
    expect(res.statusCode).toBe(401);
  });
});

describe('proteção contra CSRF', () => {
  it('recusa requisição de escrita sem o cabeçalho de segurança', async () => {
    const app = await t.appPromise;
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'a@b.com', password: 'x' } });
    expect(res.statusCode).toBe(403);
  });

  it('recusa requisição de outra origem', async () => {
    const c = await t.client();
    const res = await c.post('/api/auth/register', validUser, { origin: 'https://site-malicioso.com' });
    expect(res.statusCode).toBe(403);
  });
});

describe('confirmação de e-mail', () => {
  it('confirma com o link e o link não pode ser reutilizado', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const token = tokenFromEmail(t.mailer.lastTo(validUser.email)!.text);

    const res = await c.post('/api/auth/verify-email', { token });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.emailVerified).toBe(true);

    const again = await c.post('/api/auth/verify-email', { token });
    expect(again.statusCode).toBe(400);
    expect(again.json().error.code).toBe('INVALID_TOKEN');
  });

  it('reenviar invalida o link anterior', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const first = tokenFromEmail(t.mailer.lastTo(validUser.email)!.text);
    await c.post('/api/auth/resend-verification');
    const second = tokenFromEmail(t.mailer.lastTo(validUser.email)!.text);

    expect((await c.post('/api/auth/verify-email', { token: first })).statusCode).toBe(400);
    expect((await c.post('/api/auth/verify-email', { token: second })).statusCode).toBe(200);
  });
});

describe('redefinição de senha', () => {
  it('redefine a senha, encerra todas as sessões e aceita a nova senha', async () => {
    const owner = await t.client();
    await owner.post('/api/auth/register', validUser);

    const c = await t.client();
    expect((await c.post('/api/auth/forgot-password', { email: validUser.email })).statusCode).toBe(204);
    const token = tokenFromEmail(t.mailer.lastTo(validUser.email)!.text);

    const reset = await c.post('/api/auth/reset-password', { token, password: 'nova-senha-forte-9' });
    expect(reset.statusCode).toBe(204);

    expect((await owner.get('/api/auth/me')).statusCode).toBe(401);
    const login = await c.post('/api/auth/login', { email: validUser.email, password: 'nova-senha-forte-9' });
    expect(login.statusCode).toBe(200);
    expect(login.json().user.emailVerified).toBe(true);

    expect((await c.post('/api/auth/reset-password', { token, password: 'outra-senha-forte-9' })).statusCode).toBe(400);
  });

  it('não revela se o e-mail existe', async () => {
    const res = await (await t.client()).post('/api/auth/forgot-password', { email: 'ninguem@exemplo.com' });
    expect(res.statusCode).toBe(204);
    expect(t.mailer.outbox).toHaveLength(0);
  });

  it('recusa token expirado', async () => {
    await (await t.client()).post('/api/auth/register', validUser);
    const c = await t.client();
    await c.post('/api/auth/forgot-password', { email: validUser.email });
    const token = tokenFromEmail(t.mailer.lastTo(validUser.email)!.text);
    await t.db.update(authTokens).set({ expiresAt: new Date(Date.now() - 1000) });

    expect((await c.post('/api/auth/reset-password', { token, password: 'nova-senha-forte-9' })).statusCode).toBe(400);
  });
});
