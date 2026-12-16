/**
 * Regressões encontradas nos testes exploratórios. Cada teste descreve o problema que existia.
 */
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, addInterval, defaultFeatures, todayIn, type MaintenanceTask } from '@zelo/shared';
import { loadConfig } from '../src/config';
import { serviceRecords } from '../src/db/schema';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);

async function setup() {
  const c = await t.client();
  await c.post('/api/auth/register', validUser);
  const res = await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') });
  const propertyId = res.json().property.id as string;
  const tasks = (await c.get(`/api/properties/${propertyId}/tasks`)).json().tasks as MaintenanceTask[];
  return { c, propertyId, tasks };
}

describe('tarefas', () => {
  it('dois "concluir" simultâneos deixam a tarefa coerente, com a execução mais recente', async () => {
    const { c, tasks } = await setup();
    const task = tasks[0]!;
    const recent = addDays(today, -2);
    const old = addDays(today, -200);
    const [a, b] = await Promise.all([
      c.post(`/api/tasks/${task.id}/complete`, { doneOn: recent }),
      c.post(`/api/tasks/${task.id}/complete`, { doneOn: old }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    const after = (await c.get(`/api/tasks/${task.id}`)).json();
    expect(after.task.lastDoneOn).toBe(recent);
    expect(after.task.nextDueDate).toBe(addInterval(recent, task.intervalValue, task.intervalUnit));
    expect(after.history).toHaveLength(2);
  });

  it('desfazer a única conclusão devolve a data que a tarefa tinha antes', async () => {
    const { c, tasks } = await setup();
    const task = tasks[1]!;
    const done = (await c.post(`/api/tasks/${task.id}/complete`, { doneOn: addDays(today, -1) })).json();
    expect(done.task.nextDueDate).not.toBe(task.nextDueDate);
    expect((await c.delete(`/api/tasks/${task.id}/completions/${done.completionId}`)).statusCode).toBe(204);
    const after = (await c.get(`/api/tasks/${task.id}`)).json().task;
    expect(after.nextDueDate).toBe(task.nextDueDate);
    expect(after.lastDoneOn).toBeNull();
  });

  it('mudar a frequência sem informar a data recalcula a próxima vez a partir da última execução', async () => {
    const { c, tasks } = await setup();
    const task = tasks[2]!;
    const doneOn = addDays(today, -3);
    await c.post(`/api/tasks/${task.id}/complete`, { doneOn });
    const res = await c.patch(`/api/tasks/${task.id}`, { intervalValue: 1, intervalUnit: 'week' });
    expect(res.json().task.nextDueDate).toBe(addDays(doneOn, 7));
    // Com a data informada, ela vale.
    const manual = addDays(today, 40);
    const res2 = await c.patch(`/api/tasks/${task.id}`, { intervalValue: 2, intervalUnit: 'week', nextDueDate: manual });
    expect(res2.json().task.nextDueDate).toBe(manual);
  });

  it('includeInactive=false não mostra as tarefas pausadas', async () => {
    const { c, propertyId, tasks } = await setup();
    await c.patch(`/api/tasks/${tasks[0]!.id}`, { active: false });
    const list = (await c.get(`/api/properties/${propertyId}/tasks?includeInactive=false`)).json().tasks as MaintenanceTask[];
    expect(list.some((x) => x.id === tasks[0]!.id)).toBe(false);
    const all = (await c.get(`/api/properties/${propertyId}/tasks?includeInactive=true`)).json().tasks as MaintenanceTask[];
    expect(all.some((x) => x.id === tasks[0]!.id)).toBe(true);
  });
});

describe('características do imóvel', () => {
  it('editar as características não reativa uma tarefa que a pessoa pausou à mão', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const pid = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: ['water_tank'] })).json().property.id;
    const tasks = (await c.get(`/api/properties/${pid}/tasks`)).json().tasks as MaintenanceTask[];
    const paused = tasks[0]!;
    await c.patch(`/api/tasks/${paused.id}`, { active: false });
    await c.patch(`/api/properties/${pid}`, { features: ['water_tank', 'pool'] });
    expect((await c.get(`/api/tasks/${paused.id}`)).json().task.active).toBe(false);
  });

  it('tirar e recolocar a piscina pausa e retoma as tarefas dela, sem duplicar', async () => {
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const pid = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: ['pool'] })).json().property.id;
    const all = async () =>
      ((await c.get(`/api/properties/${pid}/tasks?includeInactive=true`)).json().tasks as MaintenanceTask[]).filter((x) =>
        /piscina/i.test(x.title),
      );
    const before = await all();
    expect(before.length).toBeGreaterThan(0);
    await c.patch(`/api/properties/${pid}`, { features: [] });
    expect((await all()).every((x) => !x.active)).toBe(true);
    await c.patch(`/api/properties/${pid}`, { features: ['pool'] });
    const after = await all();
    expect(after).toHaveLength(before.length);
    expect(after.every((x) => x.active)).toBe(true);
  });
});

describe('gastos', () => {
  it('apagar uma tarefa personalizada não transforma o gasto preventivo em corretivo', async () => {
    const { c, propertyId } = await setup();
    const task = (
      await c.post(`/api/properties/${propertyId}/tasks`, { title: 'Revisar portão', intervalValue: 6, intervalUnit: 'month', nextDueDate: today })
    ).json().task;
    await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today, costCents: 30000 });
    const before = (await c.get(`/api/properties/${propertyId}/finance`)).json().finance;
    expect(before.preventiveCents).toBe(30000);
    expect((await c.delete(`/api/tasks/${task.id}`)).statusCode).toBe(204);
    const after = (await c.get(`/api/properties/${propertyId}/finance`)).json().finance;
    expect(after.preventiveCents).toBe(30000);
  });
});

describe('entradas', () => {
  it('equipamento não pode ter sido instalado no futuro', async () => {
    const { c, propertyId } = await setup();
    const res = await c.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor', category: 'gas', installedOn: addDays(today, 2) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields.installedOn).toBeTruthy();
    const ok = await c.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor', category: 'gas', installedOn: today });
    expect(ok.statusCode).toBe(201);
    const id = ok.json().equipment.id;
    expect((await c.patch(`/api/equipment/${id}`, { installedOn: addDays(today, 30) })).statusCode).toBe(400);
    expect((await c.patch(`/api/equipment/${id}`, { name: 'Aquecedor a gás' })).statusCode).toBe(200);
  });

  it('o caractere nulo é removido em vez de causar erro 500', async () => {
    const { c } = await setup();
    const res = await c.post('/api/properties', { name: 'Casa\u0000 da praia', kind: 'house', features: [] });
    expect(res.statusCode).toBe(201);
    expect(res.json().property.name).toBe('Casa da praia');
    const login = await (await t.client()).post('/api/auth/login', { email: 'x\u0000@exemplo.com', password: 'qualquer-coisa' });
    expect(login.statusCode).toBeLessThan(500);
  });

  it('a garantia não pode terminar antes do serviço', async () => {
    const { c, propertyId, tasks } = await setup();
    const res = await c.post(`/api/properties/${propertyId}/records`, {
      title: 'Troca da torneira',
      performedOn: today,
      warrantyUntil: addDays(today, -10),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields.warrantyUntil).toBeTruthy();
    const done = await c.post(`/api/tasks/${tasks[0]!.id}/complete`, { doneOn: today, warrantyUntil: addDays(today, -1) });
    expect(done.statusCode).toBe(400);
  });

  it('um ID malformado na URL é tratado como "não encontrado"', async () => {
    const { c } = await setup();
    const res = await c.get('/api/properties/nao-e-um-id');
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('um link de e-mail cortado gera mensagem sobre o link, não sobre "campos"', async () => {
    const anon = await t.client();
    const verify = await anon.post('/api/auth/verify-email', { token: 'abc' });
    expect(verify.statusCode).toBe(400);
    expect(verify.json().error.code).toBe('INVALID_TOKEN');
    const preview = await anon.get('/api/invites/preview?token=abc');
    expect(preview.json().error.code).toBe('INVALID_TOKEN');
    expect(preview.json().error.message).not.toMatch(/campos/);
  });

  it('download=false abre o arquivo no navegador; download=1 baixa', async () => {
    const { c, propertyId } = await setup();
    const record = (await c.post(`/api/properties/${propertyId}/records`, { title: 'Foto', performedOn: today })).json().record;
    const up = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, JPEG, 'foto.jpg', 'image/jpeg');
    const id = up.json().attachment.id;
    expect((await c.get(`/api/attachments/${id}?download=false`)).headers['content-disposition']).toMatch(/^inline/);
    expect((await c.get(`/api/attachments/${id}?download=1`)).headers['content-disposition']).toMatch(/^attachment/);
  });
});

describe('selos', () => {
  it('editar ou apagar confere o selo de novo dentro da transação', async () => {
    const { c, propertyId } = await setup();
    const record = (await c.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', performedOn: today })).json().record;
    // Simula o job de selagem rodando entre a checagem e a gravação: o registro aparece selado no banco.
    await t.db.update(serviceRecords).set({ sealedAt: new Date(), sealSeq: 1, sealHash: 'x' }).where(eq(serviceRecords.id, record.id));
    expect((await c.patch(`/api/records/${record.id}`, { title: 'Pintura alterada' })).statusCode).toBe(409);
    expect((await c.delete(`/api/records/${record.id}`)).statusCode).toBe(409);
  });
});

describe('configuração', () => {
  it('produção se recusa a subir com os limites de tentativas desligados', () => {
    const base = { NODE_ENV: 'production', APP_URL: 'https://zelo.exemplo.com', DATABASE_URL: 'postgres://x' };
    expect(() => loadConfig({ ...base, RATE_LIMIT_DISABLED: 'true' })).toThrow(/RATE_LIMIT_DISABLED/);
    expect(loadConfig({ ...base }).RATE_LIMIT_DISABLED).toBe(false);
  });
});
