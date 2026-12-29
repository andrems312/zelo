import { describe, expect, it } from 'vitest';
import { addDays, todayIn, type FinanceOverview, type IntegrityReport, type Renovation, type RenovationDetail } from '@zelo/shared';
import { sealPendingRecords } from '../src/modules/records/seal';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const year = today.slice(0, 4);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email })).statusCode).toBe(201);
  return c;
}

async function setup() {
  const c = await account('dona@exemplo.com');
  const propertyId = (await c.post('/api/properties', { name: 'Apto', kind: 'apartment', features: [] })).json().property.id as string;
  const room = async (name: string, kind: string) => (await c.post(`/api/properties/${propertyId}/rooms`, { name, kind })).json().room.id as string;
  return { c, propertyId, kitchen: await room('Cozinha', 'kitchen'), bath: await room('Banheiro', 'bathroom') };
}

async function renovation(c: Client, propertyId: string, body: Record<string, unknown> = {}) {
  const res = await c.post(`/api/properties/${propertyId}/renovations`, {
    title: 'Reforma da cozinha',
    scope: 'Trocar piso e bancada, refazer a elétrica.',
    budgetCents: 3000000,
    technicalName: 'Eng. Marta Silva',
    technicalRegistry: 'CREA-SP 123456',
    artNumber: '28027230201234567',
    condoApproval: 'approved',
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().renovation as Renovation;
}

const pay = (c: Client, id: string, body: Record<string, unknown>) => c.post(`/api/renovations/${id}/payments`, { title: 'Parcela', ...body });
const get = async (c: Client, id: string) => (await c.get(`/api/renovations/${id}`)).json().renovation as RenovationDetail;
const overview = async (c: Client, propertyId: string) =>
  (await c.get(`/api/properties/${propertyId}/finance/overview?year=${year}`)).json().overview as FinanceOverview;
const photo = (c: Client, propertyId: string, id: string, stage: string, name: string) =>
  c.upload(`/api/properties/${propertyId}/attachments?renovationId=${id}&stage=${stage}`, JPEG, name);

describe('reformas', () => {
  it('planejado × realizado: pagamentos são despesas de Reforma, com conta a pagar e sem conta dupla ao concluir', async () => {
    const { c, propertyId, kitchen } = await setup();
    const r = await renovation(c, propertyId, { roomIds: [kitchen], status: 'in_progress' });
    expect(r).toMatchObject({ status: 'in_progress', startedOn: today, rooms: [{ id: kitchen, name: 'Cozinha' }], paidCents: 0 });

    expect((await pay(c, r.id, { amountCents: 1200000, dueOn: today, paidOn: today })).statusCode).toBe(201);
    expect((await pay(c, r.id, { title: 'Final', amountCents: 800000, dueOn: addDays(today, 10) })).statusCode).toBe(201);
    expect((await pay(c, r.id, { amountCents: 100, dueOn: today, paidOn: addDays(today, 2) })).statusCode).toBe(400);

    const d = await get(c, r.id);
    expect(d).toMatchObject({ paidCents: 1200000, pendingCents: 800000 });
    expect(d.payments.map((p) => [p.category, p.renovationId, p.status])).toEqual([
      ['renovation', r.id, 'paid'],
      ['renovation', r.id, 'pending'],
    ]);

    // O pago entra em Reforma; o a pagar aparece nas contas.
    let o = await overview(c, propertyId);
    // Previsão: o que falta do orçamento (R$ 30.000 − 12.000 pago − 8.000 a pagar), sem contar
    // de novo a parcela já lançada, que entra como conta.
    expect(o.forecastItems.filter((i) => i.source === 'renovation')).toEqual([
      expect.objectContaining({ title: r.title, cents: 1000000, certainty: 'estimated', category: 'renovation' }),
    ]);
    expect(o.byCategory.find((x) => x.category === 'renovation')?.spentCents).toBe(1200000);
    expect(o.bills.map((b) => b.title)).toContain('Final');

    // Concluída: o serviço guarda o valor da obra (pago + a pagar), mas o financeiro não soma de novo.
    const done = await c.post(`/api/renovations/${r.id}/complete`, { finishedOn: today });
    expect(done.statusCode, done.body).toBe(201);
    const { recordId } = done.json();
    o = await overview(c, propertyId);
    expect(o.byCategory.find((x) => x.category === 'renovation')?.spentCents).toBe(1200000);
    expect(o.totals.spentCents).toBe(1200000);
    // Concluída, a sobra do orçamento sai da previsão.
    expect(o.forecastItems.some((i) => i.source === 'renovation')).toBe(false);
    const entries = (await c.get(`/api/properties/${propertyId}/finance/entries?year=${year}`)).json().entries;
    expect(entries.filter((e: { source: string }) => e.source === 'service')).toEqual([]);

    const record = (await c.get(`/api/records/${recordId}`)).json().record;
    expect(record).toMatchObject({ kind: 'renovation', costCents: 2000000, title: 'Reforma da cozinha', room: { id: kitchen } });
    expect(record.description).toContain('ART/RRT nº 28027230201234567');
    expect(record.description).toContain('Eng. Marta Silva (CREA-SP 123456)');
    expect((await c.post(`/api/renovations/${r.id}/complete`, { finishedOn: today })).statusCode).toBe(409);
  });

  it('antes e depois vão para o serviço e entram no selo; excluir o serviço antes do selo devolve as fotos e reabre a reforma', async () => {
    const { c, propertyId, kitchen, bath } = await setup();
    const r = await renovation(c, propertyId, { roomIds: [kitchen, bath], status: 'in_progress' });
    for (const [stage, name] of [['before', 'antes.jpg'], ['during', 'obra.jpg'], ['after', 'depois.jpg']] as const) {
      expect((await photo(c, propertyId, r.id, stage, name)).statusCode).toBe(201);
    }
    expect((await get(c, r.id)).photoCounts).toEqual({ before: 1, during: 1, after: 1 });
    // Enviada na etapa errada: muda e volta.
    const obra = (await get(c, r.id)).attachments.find((a) => a.filename === 'obra.jpg')!;
    expect((await c.patch(`/api/attachments/${obra.id}/stage`, { stage: 'after' })).statusCode).toBe(200);
    expect((await get(c, r.id)).photoCounts).toEqual({ before: 1, during: 0, after: 2 });
    await c.patch(`/api/attachments/${obra.id}/stage`, { stage: 'during' });

    const { recordId } = (await c.post(`/api/renovations/${r.id}/complete`, { finishedOn: today })).json();
    let record = (await c.get(`/api/records/${recordId}`)).json().record;
    expect(record.attachments.map((a: { filename: string; stage: string }) => [a.filename, a.stage]).sort()).toEqual([
      ['antes.jpg', 'before'],
      ['depois.jpg', 'after'],
    ]);
    expect(record.room).toBeNull(); // dois ambientes: ficam no texto
    expect(record.description).toContain('Ambientes: Banheiro, Cozinha.');
    // A reforma concluída continua mostrando todas as fotos.
    expect((await get(c, r.id)).attachments).toHaveLength(3);
    // Concluída, não recebe mais arquivos.
    expect((await photo(c, propertyId, r.id, 'after', 'mais.jpg')).statusCode).toBe(409);
    // Nem muda a etapa: antes e depois já foram para o serviço.
    expect((await c.patch(`/api/attachments/${obra.id}/stage`, { stage: 'before' })).statusCode).toBe(409);

    // Excluir o serviço (ainda sem selo): as fotos voltam, nada é apagado.
    expect((await c.delete(`/api/records/${recordId}`)).statusCode).toBe(204);
    const back = await get(c, r.id);
    expect(back).toMatchObject({ status: 'in_progress', record: null, finishedOn: null, photoCounts: { before: 1, during: 1, after: 1 } });

    // Concluída de novo e selada: o selo cobre as fotos de antes e depois.
    const again = (await c.post(`/api/renovations/${r.id}/complete`, { finishedOn: today })).json();
    await sealPendingRecords(t.db, 0);
    record = (await c.get(`/api/records/${again.recordId}`)).json().record;
    expect(record.seal).toBeTruthy();
    const report = (await c.get(`/api/properties/${propertyId}/records/verify`)).json().report as IntegrityReport;
    expect(report.ok).toBe(true);
    expect(report.files).toBe(2);
    const sealedPhoto = record.attachments[0].id;
    expect((await c.delete(`/api/attachments/${sealedPhoto}`)).statusCode).toBe(409);
    expect((await c.delete(`/api/records/${again.recordId}`)).statusCode).toBe(409);
  });

  it('excluir só a que não aconteceu; com pagamento feito, cancelar; cancelada não aceita pagamento', async () => {
    const { c, propertyId } = await setup();
    const planned = await renovation(c, propertyId);
    await pay(c, planned.id, { amountCents: 5000, dueOn: addDays(today, 3) });
    expect((await c.delete(`/api/renovations/${planned.id}`)).statusCode).toBe(204);
    expect((await overview(c, propertyId)).bills).toEqual([]);

    const started = await renovation(c, propertyId, { title: 'Pintura' });
    await pay(c, started.id, { amountCents: 5000, dueOn: today, paidOn: today });
    expect((await c.delete(`/api/renovations/${started.id}`)).statusCode).toBe(409);
    expect((await c.post(`/api/renovations/${started.id}/cancel`)).json().renovation.status).toBe('canceled');
    expect((await pay(c, started.id, { amountCents: 100, dueOn: today })).statusCode).toBe(409);
    expect((await c.patch(`/api/renovations/${started.id}`, { title: 'Outra' })).statusCode).toBe(409);
    expect((await c.post(`/api/renovations/${started.id}/reopen`)).json().renovation.status).toBe('planning');
    // O dinheiro gasto continua nos gastos.
    expect((await overview(c, propertyId)).totals.spentCents).toBe(5000);
  });

  it('valida datas, ambientes e documentos do imóvel; leitor vê, não mexe; quem não é membro não acha', async () => {
    const { c, propertyId } = await setup();
    expect(
      (await c.post(`/api/properties/${propertyId}/renovations`, { title: 'Xis', plannedStartOn: today, plannedEndOn: addDays(today, -1) }))
        .statusCode,
    ).toBe(400);
    const other = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: [] })).json().property.id;
    const foreignRoom = (await c.post(`/api/properties/${other}/rooms`, { name: 'Sala', kind: 'living' })).json().room.id;
    expect((await c.post(`/api/properties/${propertyId}/renovations`, { title: 'Xis', roomIds: [foreignRoom] })).statusCode).toBe(400);

    const r = await renovation(c, propertyId);
    t.mailer.outbox.length = 0;
    await c.post(`/api/properties/${propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const reader = await account('leitor@exemplo.com');
    await reader.post('/api/invites/accept', { token });
    expect((await reader.get(`/api/properties/${propertyId}/renovations`)).json().renovations).toHaveLength(1);
    expect((await reader.patch(`/api/renovations/${r.id}`, { title: 'Outra' })).statusCode).toBe(403);
    expect((await pay(reader, r.id, { amountCents: 100, dueOn: today })).statusCode).toBe(403);
    const stranger = await account('outro@exemplo.com');
    expect((await stranger.get(`/api/renovations/${r.id}`)).statusCode).toBe(404);
  });
});
