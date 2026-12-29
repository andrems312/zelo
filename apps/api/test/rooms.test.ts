import { describe, expect, it } from 'vitest';
import { defaultFeatures, suggestedRooms, todayIn, type Room } from '@zelo/shared';
import { sealPendingRecords } from '../src/modules/records/seal';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email })).statusCode).toBe(201);
  return c;
}

async function setup() {
  const owner = await account('dona@exemplo.com');
  const res = await owner.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') });
  return { owner, propertyId: res.json().property.id as string };
}

async function addRoom(c: Client, propertyId: string, name: string, kind = 'bathroom') {
  const res = await c.post(`/api/properties/${propertyId}/rooms`, { name, kind });
  expect(res.statusCode).toBe(201);
  return res.json().room as Room;
}

const list = async (c: Client, propertyId: string) =>
  (await c.get(`/api/properties/${propertyId}/rooms`)).json().rooms as Room[];

describe('ambientes', () => {
  it('cria, lista em ordem e recusa nome repetido', async () => {
    const { owner, propertyId } = await setup();
    await addRoom(owner, propertyId, 'Cozinha', 'kitchen');
    await addRoom(owner, propertyId, 'Banheiro social');
    const dup = await owner.post(`/api/properties/${propertyId}/rooms`, { name: 'cozinha', kind: 'kitchen' });
    expect(dup.statusCode).toBe(400);
    expect(dup.json().error.fields.name).toBeTruthy();
    const rooms = await list(owner, propertyId);
    expect(rooms.map((r) => [r.name, r.position])).toEqual([
      ['Cozinha', 0],
      ['Banheiro social', 1],
    ]);
    expect(rooms[0]!.counts).toEqual({ equipment: 0, records: 0, openIssues: 0 });
  });

  it('cria os sugeridos de uma vez, pulando os que já existem', async () => {
    const { owner, propertyId } = await setup();
    await addRoom(owner, propertyId, 'Cozinha', 'kitchen');
    const suggested = suggestedRooms('house', defaultFeatures('house'));
    const res = await owner.post(`/api/properties/${propertyId}/rooms/batch`, { rooms: suggested });
    expect(res.statusCode).toBe(201);
    const names = (res.json().rooms as Room[]).map((r) => r.name);
    expect(names.filter((n) => n === 'Cozinha')).toHaveLength(1);
    expect(names).toHaveLength(suggested.length);
    expect(names).toContain('Telhado e fachada');
  });

  it('reordena', async () => {
    const { owner, propertyId } = await setup();
    const a = await addRoom(owner, propertyId, 'Sala', 'living');
    const b = await addRoom(owner, propertyId, 'Quarto', 'bedroom');
    const res = await owner.post(`/api/properties/${propertyId}/rooms/order`, { ids: [b.id, a.id] });
    expect((res.json().rooms as Room[]).map((r) => r.name)).toEqual(['Quarto', 'Sala']);
  });

  it('liga equipamentos, serviços e solicitações; o serviço herda o ambiente do equipamento', async () => {
    const { owner, propertyId } = await setup();
    const bath = await addRoom(owner, propertyId, 'Banheiro social');
    const shower = (
      await owner.post(`/api/properties/${propertyId}/equipment`, { name: 'Chuveiro', category: 'hydraulic', roomId: bath.id })
    ).json().equipment;
    expect(shower.room).toEqual({ id: bath.id, name: 'Banheiro social' });

    const record = (
      await owner.post(`/api/properties/${propertyId}/records`, {
        title: 'Troca da resistência',
        category: 'hydraulic',
        performedOn: today,
        equipmentId: shower.id,
      })
    ).json().record;
    expect(record.room).toEqual({ id: bath.id, name: 'Banheiro social' });

    const issue = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Ralo entupido', roomId: bath.id })).json().issue;
    expect(issue.room?.id).toBe(bath.id);

    // Registrar a solicitação no histórico leva o ambiente junto.
    const resolved = await owner.post(`/api/issues/${issue.id}/resolve`, { performedOn: today });
    expect(resolved.statusCode).toBe(201);
    const recordId = resolved.json().recordId as string;
    expect((await owner.get(`/api/records/${recordId}`)).json().record.room?.id).toBe(bath.id);

    const [room] = await list(owner, propertyId);
    expect(room!.counts).toEqual({ equipment: 1, records: 2, openIssues: 0 });
    expect(room!.lastServiceOn).toBe(today);
  });

  it('o ambiente de um serviço selado ainda pode ser ajustado (fica fora do selo)', async () => {
    const { owner, propertyId } = await setup();
    const kitchen = await addRoom(owner, propertyId, 'Cozinha', 'kitchen');
    const record = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'finishes', performedOn: today })
    ).json().record;
    await sealPendingRecords(t.db, 0);
    const res = await owner.patch(`/api/records/${record.id}`, { roomId: kitchen.id });
    expect(res.statusCode).toBe(200);
    expect(res.json().record.room?.id).toBe(kitchen.id);
    expect(res.json().record.seal).not.toBeNull();
    // Campo coberto pelo selo continua travado.
    expect((await owner.patch(`/api/records/${record.id}`, { title: 'Outro título' })).statusCode).toBe(409);
  });

  it('não aceita ambiente de outro imóvel', async () => {
    const { owner, propertyId } = await setup();
    const other = (await owner.post('/api/properties', { name: 'Apto', kind: 'apartment', features: [] })).json().property.id;
    const foreign = await addRoom(owner, other, 'Cozinha', 'kitchen');
    const res = await owner.post(`/api/properties/${propertyId}/equipment`, { name: 'Geladeira', roomId: foreign.id });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields.roomId).toBeTruthy();
  });

  it('apagar o ambiente não apaga nada do que estava nele', async () => {
    const { owner, propertyId } = await setup();
    const room = await addRoom(owner, propertyId, 'Garagem', 'garage');
    const item = (await owner.post(`/api/properties/${propertyId}/equipment`, { name: 'Portão', roomId: room.id })).json().equipment;
    expect((await owner.delete(`/api/rooms/${room.id}`)).statusCode).toBe(204);
    const after = (await owner.get(`/api/equipment/${item.id}`)).json().equipment;
    expect(after.name).toBe('Portão');
    expect(after.room).toBeNull();
  });

  it('quem só lê vê os ambientes mas não muda', async () => {
    const { owner, propertyId } = await setup();
    const room = await addRoom(owner, propertyId, 'Sala', 'living');
    t.mailer.outbox.length = 0;
    await owner.post(`/api/properties/${propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const reader = await account('leitor@exemplo.com');
    expect((await reader.post('/api/invites/accept', { token })).statusCode).toBe(200);

    expect(await list(reader, propertyId)).toHaveLength(1);
    const denied = await reader.patch(`/api/rooms/${room.id}`, { name: 'Sala de estar' });
    expect(denied.statusCode).toBe(403);
    expect((await reader.post(`/api/properties/${propertyId}/rooms`, { name: 'Quarto' })).statusCode).toBe(403);
  });
});
