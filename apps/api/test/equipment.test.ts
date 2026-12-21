import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, defaultFeatures, todayIn, type Equipment, type EquipmentEvent, type ServiceRecord } from '@zelo/shared';
import { attachments, equipment, notifications } from '../src/db/schema';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const PDF = new TextEncoder().encode('%PDF-1.4\n%manual\n');

type Client = Awaited<ReturnType<typeof t.client>>;

async function setup(email = validUser.email) {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email });
  const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  return { c, propertyId };
}

async function newEquipment(c: Client, propertyId: string, body: object = {}) {
  const res = await c.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor a gás', category: 'gas', ...body });
  expect(res.statusCode).toBe(201);
  return res.json().equipment as Equipment;
}

async function detail(c: Client, id: string) {
  const res = await c.get(`/api/equipment/${id}`);
  expect(res.statusCode).toBe(200);
  return res.json() as { equipment: Equipment; records: ServiceRecord[]; events: EquipmentEvent[]; role: string };
}

/** Simula a passagem do prazo de exclusão (48h). */
async function age(id: string) {
  await t.db.update(equipment).set({ createdAt: new Date(Date.now() - 49 * 3600 * 1000) }).where(eq(equipment.id, id));
}

describe('história do equipamento', () => {
  it('reúne os serviços feitos nele, com total e último serviço', async () => {
    const { c, propertyId } = await setup();
    const heater = await newEquipment(c, propertyId);
    const post = (body: object) =>
      c.post(`/api/properties/${propertyId}/records`, { category: 'gas', equipmentId: heater.id, ...body });
    await post({ title: 'Instalação do aquecedor', kind: 'installation', performedOn: addDays(today, -400), costCents: 90000 });
    await post({ title: 'Revisão anual', kind: 'maintenance', performedOn: addDays(today, -30), costCents: 25000 });
    const wrong = (await post({ title: 'Lançado errado', performedOn: addDays(today, -10), costCents: 5000 })).json().record;
    await c.post(`/api/records/${wrong.id}/seal`);
    await c.post(`/api/records/${wrong.id}/void`, { reason: 'Era de outro aparelho' });
    await c.post(`/api/properties/${propertyId}/records`, { title: 'Outro serviço', performedOn: today });

    const d = await detail(c, heater.id);
    expect(d.records.map((r) => r.title)).toEqual(['Lançado errado', 'Revisão anual', 'Instalação do aquecedor']);
    // Anulados aparecem na história, mas não contam.
    expect(d.equipment.services).toEqual({ count: 2, lastOn: addDays(today, -30), totalCents: 115000 });
    const list = (await c.get(`/api/properties/${propertyId}/equipment`)).json().equipment as Equipment[];
    expect(list[0]!.services.count).toBe(2);
  });

  it('registra criação, edições (antes e depois) e arquivos', async () => {
    const { c, propertyId } = await setup();
    const heater = await newEquipment(c, propertyId, { brand: 'Rinnai' });
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'Gás Já', specialty: 'gas' })).json().provider;
    await c.patch(`/api/equipment/${heater.id}`, { brand: 'Rinnai', model: 'E21', providerId: provider.id });
    await c.patch(`/api/equipment/${heater.id}`, { name: 'Aquecedor a gás' }); // nada mudou: sem linha
    const up = await c.upload(`/api/properties/${propertyId}/attachments?equipmentId=${heater.id}`, PDF, 'manual.pdf');
    await c.delete(`/api/attachments/${up.json().attachment.id}`);

    const { events } = await detail(c, heater.id);
    expect(events.map((e) => e.action)).toEqual(['file_removed', 'file_added', 'updated', 'created']);
    expect(events[2]!.changes).toEqual({ model: { from: null, to: 'E21' }, providerName: { from: null, to: 'Gás Já' } });
    expect(events[0]).toMatchObject({ changes: { filename: 'manual.pdf' }, userName: validUser.name });
  });

  it('nota e manual só saem nas primeiras 48h; depois ficam com o equipamento', async () => {
    const { c, propertyId } = await setup();
    const heater = await newEquipment(c, propertyId);
    const up = (await c.upload(`/api/properties/${propertyId}/attachments?equipmentId=${heater.id}`, PDF, 'nota.pdf')).json();
    await t.db
      .update(attachments)
      .set({ createdAt: new Date(Date.now() - 49 * 3600_000) })
      .where(eq(attachments.id, up.attachment.id));
    const res = await c.delete(`/api/attachments/${up.attachment.id}`);
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain('fora de uso');
    expect((await detail(c, heater.id)).equipment.attachments).toHaveLength(1);
  });
});

describe('fora de uso', () => {
  it('exclui só nas primeiras 48h; depois, tira de uso e a história fica', async () => {
    const { c, propertyId } = await setup();
    const fresh = await newEquipment(c, propertyId, { name: 'Cadastro errado' });
    expect(fresh.deletable).toBe(true);
    expect((await c.delete(`/api/equipment/${fresh.id}`)).statusCode).toBe(204);

    const old = await newEquipment(c, propertyId, { installedOn: addDays(today, -800) });
    await c.post(`/api/properties/${propertyId}/records`, { title: 'Revisão', performedOn: addDays(today, -100), equipmentId: old.id });
    await age(old.id);
    const del = await c.delete(`/api/equipment/${old.id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json().error.message).toContain('fora de uso');

    const novo = await newEquipment(c, propertyId, { name: 'Aquecedor novo' });
    const bad = await c.post(`/api/equipment/${old.id}/retire`, { retiredOn: addDays(today, -900), reason: 'replaced' });
    expect(bad.statusCode).toBe(400);
    expect((await c.post(`/api/equipment/${old.id}/retire`, { retiredOn: addDays(today, 1), reason: 'broken' })).statusCode).toBe(400);
    const self = await c.post(`/api/equipment/${old.id}/retire`, { retiredOn: today, reason: 'replaced', replacedById: old.id });
    expect(self.statusCode).toBe(400);

    const res = await c.post(`/api/equipment/${old.id}/retire`, {
      retiredOn: today,
      reason: 'replaced',
      replacedById: novo.id,
      note: 'Trocador de calor furado',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().equipment.retired).toEqual({
      on: today,
      reason: 'replaced',
      note: 'Trocador de calor furado',
      replacedById: novo.id,
      replacedByName: 'Aquecedor novo',
    });
    expect((await c.post(`/api/equipment/${old.id}/retire`, { retiredOn: today, reason: 'broken' })).statusCode).toBe(409);

    const d = await detail(c, old.id);
    expect(d.records).toHaveLength(1);
    expect(d.events[0]).toMatchObject({ action: 'retired', changes: { reason: 'replaced', retiredOn: today } });
    expect((await detail(c, novo.id)).equipment.replaces).toEqual({ id: old.id, name: 'Aquecedor a gás' });

    // Equipamento fora de uso não pode ser o substituto de outro.
    const third = await newEquipment(c, propertyId, { name: 'Bomba' });
    const viaRetired = await c.post(`/api/equipment/${third.id}/retire`, { retiredOn: today, reason: 'replaced', replacedById: old.id });
    expect(viaRetired.statusCode).toBe(400);

    const back = await c.post(`/api/equipment/${old.id}/reactivate`);
    expect(back.json().equipment).toMatchObject({ retired: null });
    expect((await detail(c, novo.id)).equipment.replaces).toBeNull();
    expect((await c.post(`/api/equipment/${old.id}/reactivate`)).statusCode).toBe(409);
  });

  it('dois pedidos simultâneos de tirar de uso gravam uma retirada só', async () => {
    const { c, propertyId } = await setup();
    const item = await newEquipment(c, propertyId);
    const results = await Promise.all([
      c.post(`/api/equipment/${item.id}/retire`, { retiredOn: today, reason: 'broken' }),
      c.post(`/api/equipment/${item.id}/retire`, { retiredOn: today, reason: 'broken' }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const back = await Promise.all([
      c.post(`/api/equipment/${item.id}/reactivate`),
      c.post(`/api/equipment/${item.id}/reactivate`),
    ]);
    expect(back.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const events = (await detail(c, item.id)).events.map((e: { action: string }) => e.action);
    expect(events.filter((a: string) => a === 'retired')).toHaveLength(1);
    expect(events.filter((a: string) => a === 'reactivated')).toHaveLength(1);
  });

  it('fora de uso, a garantia não gera aviso nem aparece no painel', async () => {
    const { c, propertyId } = await setup();
    const item = await newEquipment(c, propertyId, { warrantyUntil: addDays(today, 10) });
    expect((await c.get('/api/overview')).json().warranties).toHaveLength(1);
    await c.post(`/api/equipment/${item.id}/retire`, { retiredOn: today, reason: 'removed' });
    expect((await c.get('/api/overview')).json().warranties).toHaveLength(0);
    expect((await detail(c, item.id)).equipment.warranty).toBe('none');
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(await t.db.$count(notifications, eq(notifications.equipmentId, item.id))).toBe(0);
  });

  it('quem só vê consulta a ficha, mas não tira de uso; outro imóvel não enxerga', async () => {
    const a = await setup();
    const item = await newEquipment(a.c, a.propertyId);
    await a.c.post(`/api/properties/${a.propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = decodeURIComponent(t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    await viewer.post('/api/invites/accept', { token });

    expect((await detail(viewer, item.id)).role).toBe('viewer');
    expect((await viewer.post(`/api/equipment/${item.id}/retire`, { retiredOn: today, reason: 'broken' })).statusCode).toBe(403);
    const stranger = await setup('estranho@exemplo.com');
    expect((await stranger.c.get(`/api/equipment/${item.id}`)).statusCode).toBe(404);
  });
});
