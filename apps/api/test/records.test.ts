import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, defaultFeatures, todayIn, type IntegrityReport, type ServiceRecord } from '@zelo/shared';
import { attachments, equipment, notifications, serviceRecords, users } from '../src/db/schema';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { sealPendingRecords } from '../src/modules/records/seal';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

// Arquivos mínimos com as assinaturas reais de cada formato.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
const PDF = new TextEncoder().encode('%PDF-1.4\n%fake pdf para teste\n');
const FAKE = new TextEncoder().encode('<script>alert(1)</script>');

type Client = Awaited<ReturnType<typeof t.client>>;

async function owner(email = validUser.email) {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email });
  return c;
}

async function setup(email?: string) {
  const c = await owner(email);
  const res = await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') });
  const property = res.json().property as { id: string };
  const tasks = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks as { id: string; title: string }[];
  return { c, propertyId: property.id, task: tasks[0]! };
}

async function newRecord(c: Client, propertyId: string, extra: object = {}) {
  const res = await c.post(`/api/properties/${propertyId}/records`, {
    title: 'Troca do chuveiro',
    category: 'electrical',
    performedOn: today,
    ...extra,
  });
  expect(res.statusCode).toBe(201);
  return res.json().record as ServiceRecord;
}

async function verify(c: Client, propertyId: string) {
  const res = await c.get(`/api/properties/${propertyId}/records/verify`);
  expect(res.statusCode).toBe(200);
  return res.json().report as IntegrityReport;
}

describe('registros de serviço', () => {
  it('concluir uma tarefa cria o registro com prestador, custo e garantia', async () => {
    const { c, propertyId, task } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador', phone: '(11) 98888-7777' })).json()
      .provider;

    const res = await c.post(`/api/tasks/${task.id}/complete`, {
      doneOn: today,
      notes: 'Tudo certo',
      providerId: provider.id,
      costCents: 18000,
      warrantyUntil: addDays(today, 90),
    });
    expect(res.statusCode).toBe(201);
    const { recordId } = res.json();

    const record = (await c.get(`/api/records/${recordId}`)).json().record as ServiceRecord;
    expect(record).toMatchObject({ title: task.title, description: 'Tudo certo', providerName: 'João Encanador', costCents: 18000 });
    expect(record.seal).toBeNull();

    const history = (await c.get(`/api/tasks/${task.id}`)).json().history;
    expect(history[0].record).toMatchObject({ id: recordId, costCents: 18000, sealed: false, attachmentCount: 0 });

    const providers = (await c.get(`/api/properties/${propertyId}/providers`)).json().providers;
    expect(providers[0].stats).toMatchObject({ services: 1, totalCents: 18000, lastServiceOn: today });
  });

  it('valida data futura e prestador de outro imóvel', async () => {
    const a = await setup();
    const b = await setup('joao@exemplo.com');
    const foreign = (await b.c.post(`/api/properties/${b.propertyId}/providers`, { name: 'Outro' })).json().provider;

    const future = await a.c.post(`/api/properties/${a.propertyId}/records`, { title: 'Pintura', performedOn: addDays(today, 3) });
    expect(future.statusCode).toBe(400);
    const wrongProvider = await a.c.post(`/api/properties/${a.propertyId}/records`, {
      title: 'Pintura',
      performedOn: today,
      providerId: foreign.id,
    });
    expect(wrongProvider.statusCode).toBe(400);
    expect(wrongProvider.json().error.fields.providerId).toBeDefined();
  });

  it('isola registros e anexos entre contas', async () => {
    const a = await setup();
    const record = await newRecord(a.c, a.propertyId);
    const up = await a.c.upload(`/api/properties/${a.propertyId}/attachments?recordId=${record.id}`, JPEG, 'foto.jpg');
    const b = await owner('joao@exemplo.com');

    expect((await b.get(`/api/records/${record.id}`)).statusCode).toBe(404);
    expect((await b.get(`/api/attachments/${up.json().attachment.id}`)).statusCode).toBe(404);
    expect((await b.delete(`/api/attachments/${up.json().attachment.id}`)).statusCode).toBe(404);
    expect((await b.post(`/api/records/${record.id}/seal`)).statusCode).toBe(404);
    expect((await b.upload(`/api/properties/${a.propertyId}/attachments?recordId=${record.id}`, JPEG, 'x.jpg')).statusCode).toBe(404);
  });
});

describe('anexos', () => {
  it('aceita foto e PDF, identifica o tipo pelo conteúdo e serve com cabeçalhos seguros', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);

    // Extensão e tipo mentirosos não enganam: vale o conteúdo.
    const photo = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, JPEG, '../../etc/foto final.png', 'image/png');
    expect(photo.statusCode).toBe(201);
    expect(photo.json().attachment).toMatchObject({ mimeType: 'image/jpeg', filename: 'foto final.png', sizeBytes: JPEG.length });

    const pdf = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'nota fiscal.pdf');
    expect(pdf.json().attachment.mimeType).toBe('application/pdf');

    const fake = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, FAKE, 'foto.jpg', 'image/jpeg');
    expect(fake.statusCode).toBe(400);

    const file = await c.get(`/api/attachments/${photo.json().attachment.id}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.equals(Buffer.from(JPEG))).toBe(true);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.headers['content-security-policy']).toContain('sandbox');
    expect(file.headers['cache-control']).toContain('private');

    const cached = await c.get(`/api/attachments/${photo.json().attachment.id}`, { 'if-none-match': file.headers.etag });
    expect(cached.statusCode).toBe(304);

    const download = await c.get(`/api/attachments/${pdf.json().attachment.id}?download=1`);
    expect(download.headers['content-disposition']).toMatch(/^attachment; filename="nota fiscal.pdf"/);

    expect((await c.delete(`/api/attachments/${photo.json().attachment.id}`)).statusCode).toBe(204);
    const after = (await c.get(`/api/records/${record.id}`)).json().record as ServiceRecord;
    expect(after.attachments.map((a) => a.filename)).toEqual(['nota fiscal.pdf']);
    // Só o PDF sobrou no disco (e nenhum arquivo temporário).
    expect(readdirSync(path.join(t.storageDir, 'properties', propertyId))).toHaveLength(1);
  });

  it('exige um dono para o arquivo', async () => {
    const { c, propertyId } = await setup();
    const res = await c.upload(`/api/properties/${propertyId}/attachments`, JPEG, 'foto.jpg');
    expect(res.statusCode).toBe(400);
  });
});

describe('selo de integridade', () => {
  it('encadeia os selos e trava o registro depois de selado', async () => {
    const { c, propertyId, task } = await setup();
    const first = await newRecord(c, propertyId);
    await c.upload(`/api/properties/${propertyId}/attachments?recordId=${first.id}`, JPEG, 'antes.jpg');
    const second = await newRecord(c, propertyId, { title: 'Revisão do telhado' });

    const s1 = (await c.post(`/api/records/${first.id}/seal`)).json().record as ServiceRecord;
    const s2 = (await c.post(`/api/records/${second.id}/seal`)).json().record as ServiceRecord;
    expect(s1.seal).toMatchObject({ seq: 1, prevHash: null });
    expect(s1.seal!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(s2.seal).toMatchObject({ seq: 2, prevHash: s1.seal!.hash });

    // Selar de novo não muda nada.
    const again = (await c.post(`/api/records/${first.id}/seal`)).json().record as ServiceRecord;
    expect(again.seal).toEqual(s1.seal);

    expect((await c.patch(`/api/records/${first.id}`, { title: 'Outra coisa' })).statusCode).toBe(409);
    expect((await c.delete(`/api/records/${first.id}`)).statusCode).toBe(409);
    // O arquivo que entrou no selo não sai.
    expect((await c.delete(`/api/attachments/${s1.attachments[0]!.id}`)).statusCode).toBe(409);

    // Conclusão de tarefa selada não pode ser desfeita.
    const done = (await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today })).json();
    await c.post(`/api/records/${done.recordId}/seal`);
    expect((await c.delete(`/api/tasks/${task.id}/completions/${done.completionId}`)).statusCode).toBe(409);

    const report = await verify(c, propertyId);
    expect(report).toMatchObject({ ok: true, records: 3, files: 1, problems: [] });
  });

  it('detecta adulteração no banco e nos arquivos', async () => {
    const { c, propertyId } = await setup();
    const a = await newRecord(c, propertyId, { costCents: 50000 });
    const photo = (await c.upload(`/api/properties/${propertyId}/attachments?recordId=${a.id}`, JPEG, 'foto.jpg')).json().attachment;
    const b = await newRecord(c, propertyId);
    const cRec = await newRecord(c, propertyId);
    for (const r of [a, b, cRec]) await c.post(`/api/records/${r.id}/seal`);
    expect((await verify(c, propertyId)).ok).toBe(true);

    // Alguém com acesso ao banco muda o valor pago...
    await t.db.update(serviceRecords).set({ costCents: 5000 }).where(eq(serviceRecords.id, a.id));
    // ...troca a foto no disco...
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, photo.id));
    writeFileSync(path.join(t.storageDir, ...row!.storageKey.split('/')), Buffer.from([0xff, 0xd8, 0xff, 0x00]));
    // ...e apaga um registro do meio.
    await t.db.delete(serviceRecords).where(eq(serviceRecords.id, b.id));

    const report = await verify(c, propertyId);
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recordId: a.id, issue: 'content_changed' }),
        expect.objectContaining({ recordId: a.id, issue: 'file_changed', detail: 'foto.jpg' }),
        expect.objectContaining({ recordId: cRec.id, issue: 'chain_broken' }),
      ]),
    );
  });

  it('sela automaticamente depois do prazo de correção', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    expect((await sealPendingRecords(t.db, 48)).sealed).toBe(0);
    const later = new Date(Date.now() + 49 * 3600_000);
    expect((await sealPendingRecords(t.db, 48, later)).sealed).toBe(1);
    const sealed = (await c.get(`/api/records/${record.id}`)).json().record as ServiceRecord;
    expect(sealed.seal?.seq).toBe(1);
  });

  it('comprovante complementar entra depois do selo sem mexer nele', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, JPEG, 'antes.jpg');
    const sealed = (await c.post(`/api/records/${record.id}/seal`)).json().record as ServiceRecord;

    const res = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'recibo.pdf');
    expect(res.statusCode, res.body).toBe(201);
    const extra = res.json().attachment;
    expect(extra).toMatchObject({ filename: 'recibo.pdf', addedAfterSeal: true });

    const after = (await c.get(`/api/records/${record.id}`)).json().record as ServiceRecord;
    expect(after.seal).toEqual(sealed.seal);
    expect(after.attachments.map((a) => [a.filename, a.addedAfterSeal])).toEqual([
      ['antes.jpg', false],
      ['recibo.pdf', true],
    ]);
    // O selo continua batendo, e o arquivo complementar também é conferido no armazenamento.
    expect(await verify(c, propertyId)).toMatchObject({ ok: true, records: 1, files: 2, problems: [] });
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, extra.id));
    writeFileSync(path.join(t.storageDir, ...row!.storageKey.split('/')), Buffer.from('%PDF-trocado'));
    expect((await verify(c, propertyId)).problems).toEqual([
      expect.objectContaining({ recordId: record.id, issue: 'file_changed', detail: 'recibo.pdf' }),
    ]);

    // Se for engano, sai no prazo de correção; depois disso, fica.
    expect((await c.delete(`/api/attachments/${extra.id}`)).statusCode).toBe(204);
    const late = (await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'nota.pdf')).json().attachment;
    await t.db
      .update(attachments)
      .set({ createdAt: new Date(Date.now() - 49 * 3600_000) })
      .where(eq(attachments.id, late.id));
    const blocked = await c.delete(`/api/attachments/${late.id}`);
    expect(blocked.statusCode).toBe(400);
    expect(blocked.json().error.message).toMatch(/fora do selo/);

    // Quem não participa do imóvel não junta comprovante.
    const stranger = await owner('visita@exemplo.com');
    expect(
      (await stranger.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'x.pdf')).statusCode,
    ).toBe(404);
  });

  it('registro anulado não recebe arquivo novo', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    await c.post(`/api/records/${record.id}/seal`);
    await c.post(`/api/records/${record.id}/void`, { reason: 'Lançado no imóvel errado' });
    const res = await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'recibo.pdf');
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toMatch(/anulado/);
  });

  it('anula registro selado sem quebrar a corrente', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    expect((await c.post(`/api/records/${record.id}/void`, { reason: 'Lançado no imóvel errado' })).statusCode).toBe(409);
    await c.post(`/api/records/${record.id}/seal`);
    const voided = await c.post(`/api/records/${record.id}/void`, { reason: 'Lançado no imóvel errado' });
    expect(voided.json().record.voided).toMatchObject({ reason: 'Lançado no imóvel errado', byName: validUser.name });
    expect((await c.post(`/api/records/${record.id}/void`, { reason: 'De novo, por engano' })).statusCode).toBe(409);
    expect((await verify(c, propertyId)).ok).toBe(true);
  });

  it('excluir uma tarefa personalizada mantém o histórico dela', async () => {
    const { c, propertyId } = await setup();
    const task = (
      await c.post(`/api/properties/${propertyId}/tasks`, {
        title: 'Limpar o aquário',
        intervalValue: 1,
        intervalUnit: 'month',
        nextDueDate: today,
      })
    ).json().task;
    const done = (await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today })).json();
    await c.post(`/api/records/${done.recordId}/seal`);
    expect((await c.delete(`/api/tasks/${task.id}`)).statusCode).toBe(204);

    const records = (await c.get(`/api/properties/${propertyId}/records`)).json().records as ServiceRecord[];
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ title: 'Limpar o aquário', taskId: null, completionId: null });
    expect((await verify(c, propertyId)).ok).toBe(true);
  });

  it('apagar um registro não selado de tarefa desfaz a conclusão', async () => {
    const { c, task } = await setup();
    const before = (await c.get(`/api/tasks/${task.id}`)).json().task;
    const done = (await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today })).json();
    expect((await c.delete(`/api/records/${done.recordId}`)).statusCode).toBe(204);
    const after = (await c.get(`/api/tasks/${task.id}`)).json();
    expect(after.history).toHaveLength(0);
    expect(after.task.lastDoneOn).toBe(before.lastDoneOn);
  });
});

describe('serviço avulso que conta como manutenção do plano', () => {
  type Task = { id: string; title: string; nextDueDate: string; lastDoneOn: string | null };
  const taskOf = async (c: Client, id: string) => (await c.get(`/api/tasks/${id}`)).json() as {
    task: Task;
    history: { id: string; fromRecord: boolean; record: { id: string } | null }[];
  };

  it('registrar já ligado à tarefa faz o plano andar, uma vez só', async () => {
    const { c, propertyId, task } = await setup();
    const record = await newRecord(c, propertyId, { title: 'Revisão feita pelo técnico', costCents: 18000, taskId: task.id });
    expect(record).toMatchObject({ taskId: task.id, costCents: 18000, title: 'Revisão feita pelo técnico' });
    expect(record.completionId).toBeTruthy();

    const after = await taskOf(c, task.id);
    expect(after.task.lastDoneOn).toBe(today);
    expect(after.task.nextDueDate > today).toBe(true);
    expect(after.history).toEqual([expect.objectContaining({ fromRecord: true, record: expect.objectContaining({ id: record.id }) })]);

    // Contar de novo o mesmo serviço não gera outra execução.
    const again = await c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id });
    expect(again.statusCode).toBe(409);
    expect((await taskOf(c, task.id)).history).toHaveLength(1);
    // O gasto entra uma vez, agora como preventivo.
    const finance = (await c.get(`/api/properties/${propertyId}/finance`)).json();
    expect(finance.finance).toMatchObject({ totalCents: 18000, preventiveCents: 18000, count: 1 });
  });

  it('serviço já selado passa a contar sem mudar o selo; desfazer pela tarefa só desliga', async () => {
    const { c, propertyId, task } = await setup();
    const before = (await taskOf(c, task.id)).task;
    const record = await newRecord(c, propertyId, { title: 'Revisão do técnico', performedOn: addDays(today, -10) });
    const sealed = (await c.post(`/api/records/${record.id}/seal`)).json().record as ServiceRecord;

    const res = await c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().record).toMatchObject({ taskId: task.id, seal: sealed.seal });
    expect((await taskOf(c, task.id)).task.lastDoneOn).toBe(addDays(today, -10));
    expect(await verify(c, propertyId)).toMatchObject({ ok: true, records: 1 });

    const { history } = await taskOf(c, task.id);
    expect((await c.delete(`/api/tasks/${task.id}/completions/${history[0]!.id}`)).statusCode).toBe(204);
    const kept = (await c.get(`/api/records/${record.id}`)).json().record as ServiceRecord;
    expect(kept).toMatchObject({ id: record.id, taskId: null, completionId: null, seal: sealed.seal });
    expect((await taskOf(c, task.id)).task).toMatchObject({ lastDoneOn: before.lastDoneOn, nextDueDate: before.nextDueDate });
    expect((await verify(c, propertyId)).ok).toBe(true);
  });

  it('serviço mais antigo que a última execução entra no histórico sem mexer na próxima data', async () => {
    const { c, propertyId, task } = await setup();
    await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today });
    const current = (await taskOf(c, task.id)).task;
    const old = await newRecord(c, propertyId, { performedOn: addDays(today, -30) });
    expect((await c.post(`/api/records/${old.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);
    const after = await taskOf(c, task.id);
    expect(after.task).toMatchObject({ lastDoneOn: current.lastDoneOn, nextDueDate: current.nextDueDate });
    expect(after.history).toHaveLength(2);
  });

  it('dois pedidos ao mesmo tempo contam o serviço uma vez só', async () => {
    const { c, propertyId, task } = await setup();
    const record = await newRecord(c, propertyId);
    const results = await Promise.all([
      c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id }),
      c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect((await taskOf(c, task.id)).history).toHaveLength(1);
  });

  it('apagar o serviço ainda não selado desfaz a execução; tarefa de outro imóvel e registro anulado não servem', async () => {
    const { c, propertyId, task } = await setup();
    const before = (await taskOf(c, task.id)).task;
    const record = await newRecord(c, propertyId, { taskId: task.id });
    expect((await c.delete(`/api/records/${record.id}`)).statusCode).toBe(204);
    expect((await taskOf(c, task.id)).task).toMatchObject({ lastDoneOn: before.lastDoneOn, nextDueDate: before.nextDueDate });
    expect((await taskOf(c, task.id)).history).toHaveLength(0);

    const other = await setup('outra@exemplo.com');
    const res = await c.post(`/api/properties/${propertyId}/records`, {
      title: 'Serviço',
      category: 'other',
      performedOn: today,
      taskId: other.task.id,
    });
    expect(res.statusCode).toBe(400);
    expect((await c.get(`/api/properties/${propertyId}/records`)).json().records).toHaveLength(0);

    const voided = await newRecord(c, propertyId);
    await c.post(`/api/records/${voided.id}/seal`);
    await c.post(`/api/records/${voided.id}/void`, { reason: 'Lançado no imóvel errado' });
    expect((await c.post(`/api/records/${voided.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(409);
  });
});

describe('prestadores e equipamentos', () => {
  it('apagar o prestador preserva o nome nos registros', async () => {
    const { c, propertyId } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'Ana Eletricista', email: 'ANA@Exemplo.com', rating: 5 })).json()
      .provider;
    expect(provider.email).toBe('ana@exemplo.com');
    const record = await newRecord(c, propertyId, { providerId: provider.id });
    expect((await c.delete(`/api/providers/${provider.id}`)).statusCode).toBe(204);
    const after = (await c.get(`/api/records/${record.id}`)).json().record as ServiceRecord;
    expect(after).toMatchObject({ providerId: null, providerName: 'Ana Eletricista' });

    const invalid = await c.post(`/api/properties/${propertyId}/providers`, { name: 'X', phone: 'abc', email: 'nao' });
    expect(Object.keys(invalid.json().error.fields)).toEqual(expect.arrayContaining(['name', 'phone', 'email']));
  });

  it('equipamento com garantia, anexos e exclusão completa', async () => {
    const { c, propertyId } = await setup();
    const bad = await c.post(`/api/properties/${propertyId}/equipment`, {
      name: 'Ar-condicionado da sala',
      installedOn: today,
      warrantyUntil: addDays(today, -1),
    });
    expect(bad.statusCode).toBe(400);

    const res = await c.post(`/api/properties/${propertyId}/equipment`, {
      name: 'Ar-condicionado da sala',
      category: 'climate',
      brand: 'Marca X',
      installedOn: addDays(today, -300),
      warrantyUntil: addDays(today, 20),
    });
    expect(res.statusCode).toBe(201);
    const item = res.json().equipment;
    expect(item.warranty).toBe('expiring');

    const manual = await c.upload(`/api/properties/${propertyId}/attachments?equipmentId=${item.id}`, PDF, 'manual.pdf');
    expect(manual.statusCode).toBe(201);
    const list = (await c.get(`/api/properties/${propertyId}/equipment`)).json().equipment;
    expect(list[0].attachments).toHaveLength(1);

    const patched = await c.patch(`/api/equipment/${item.id}`, { warrantyUntil: addDays(today, 400) });
    expect(patched.json().equipment.warranty).toBe('active');

    const overview = (await c.get('/api/overview')).json();
    expect(overview.warranties).toHaveLength(0);
    await c.patch(`/api/equipment/${item.id}`, { warrantyUntil: addDays(today, 10) });
    expect((await c.get('/api/overview')).json().warranties[0]).toMatchObject({ kind: 'equipment', id: item.id });

    expect((await c.delete(`/api/equipment/${item.id}`)).statusCode).toBe(204);
    expect(readdirSync(path.join(t.storageDir, 'properties', propertyId))).toHaveLength(0);
  });
});

describe('avisos de garantia', () => {
  it('avisa 30 dias antes do fim da garantia, uma vez só, com e-mail', async () => {
    const { c, propertyId } = await setup();
    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    await c.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor', warrantyUntil: addDays(today, 25) });
    await c.post(`/api/properties/${propertyId}/equipment`, { name: 'Bomba', warrantyUntil: addDays(today, 90) });
    await newRecord(c, propertyId, { title: 'Impermeabilização', warrantyUntil: addDays(today, 10) });

    // Ignora os avisos das tarefas do plano neste teste.
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    const warranty = await t.db.select().from(notifications).where(eq(notifications.kind, 'warranty_expiring'));
    expect(warranty).toHaveLength(2);
    expect(warranty.filter((n) => n.equipmentId)).toHaveLength(1);
    expect(warranty.filter((n) => n.recordId)).toHaveLength(1);

    const again = await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(again.created).toBe(0);

    const mail = t.mailer.outbox.at(-1)!;
    expect(mail.text).toContain('Aquecedor');
    expect(mail.text).toContain('garantia acaba em');

    const list = (await c.get('/api/notifications')).json().notifications;
    const equipNotice = list.find((n: { equipmentId: string | null }) => n.equipmentId);
    expect(equipNotice).toMatchObject({ kind: 'warranty_expiring', title: 'Aquecedor', propertyId });
  });
});

describe('exclusão de conta (LGPD)', () => {
  it('com imóvel próprio ativo, recusa; com ele na lixeira, apaga tudo, com os arquivos', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, JPEG, 'foto.jpg');
    await c.post(`/api/records/${record.id}/seal`);
    await t.db.insert(equipment).values({ propertyId, name: 'Portão', category: 'security' });
    expect(existsSync(path.join(t.storageDir, 'properties', propertyId))).toBe(true);

    const blocked = await c.post('/api/account/delete', { password: validUser.password });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.message).toContain('transfira ou exclua');
    expect((await c.get(`/api/properties/${propertyId}`)).statusCode).toBe(200);

    expect((await c.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(204);
    const res = await c.post('/api/account/delete', { password: validUser.password });
    expect(res.statusCode).toBe(204);
    expect(await t.db.$count(serviceRecords)).toBe(0);
    expect(await t.db.$count(attachments)).toBe(0);
    expect(await t.db.$count(equipment)).toBe(0);
    expect(existsSync(path.join(t.storageDir, 'properties', propertyId))).toBe(false);
  });
});

describe('tipo de serviço e equipamento do registro', () => {
  async function newEquipment(c: Client, propertyId: string, name = 'Ar-condicionado da sala') {
    const res = await c.post(`/api/properties/${propertyId}/equipment`, { name, category: 'climate' });
    expect(res.statusCode).toBe(201);
    return res.json().equipment as { id: string };
  }

  it('grava tipo e equipamento, e só aceita equipamento do mesmo imóvel', async () => {
    const { c, propertyId } = await setup();
    const ac = await newEquipment(c, propertyId);
    const record = await newRecord(c, propertyId, { kind: 'repair', equipmentId: ac.id });
    expect(record).toMatchObject({ kind: 'repair', equipmentId: ac.id, equipmentName: 'Ar-condicionado da sala' });
    expect((await newRecord(c, propertyId)).kind).toBeNull();

    const other = await setup('outro@exemplo.com');
    const foreign = await newEquipment(other.c, other.propertyId);
    const bad = await c.post(`/api/properties/${propertyId}/records`, {
      title: 'Conserto',
      performedOn: today,
      equipmentId: foreign.id,
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.fields).toMatchObject({ equipmentId: expect.any(String) });
    expect((await c.patch(`/api/records/${record.id}`, { kind: 'painting' })).statusCode).toBe(400);
  });

  it('editar só um campo não zera a categoria (regressão)', async () => {
    const { c, propertyId } = await setup();
    const ac = await newEquipment(c, propertyId);
    expect((await c.patch(`/api/equipment/${ac.id}`, { name: 'Split da sala' })).json().equipment.category).toBe('climate');
    const record = await newRecord(c, propertyId);
    expect((await c.patch(`/api/records/${record.id}`, { title: 'Troca do chuveiro elétrico' })).json().record.category).toBe(
      'electrical',
    );
    const features = (await c.get(`/api/properties/${propertyId}`)).json().property.features;
    expect(features.length).toBeGreaterThan(0);
    await c.patch(`/api/properties/${propertyId}`, { name: 'Casa nova' });
    expect((await c.get(`/api/properties/${propertyId}`)).json().property.features).toEqual(features);
  });

  it('a classificação muda depois do selo sem quebrar a integridade; o resto continua travado', async () => {
    const { c, propertyId } = await setup();
    const ac = await newEquipment(c, propertyId);
    const record = await newRecord(c, propertyId);
    await c.post(`/api/records/${record.id}/seal`);

    const classified = await c.patch(`/api/records/${record.id}`, { kind: 'replacement', equipmentId: ac.id });
    expect(classified.statusCode).toBe(200);
    expect(classified.json().record).toMatchObject({ kind: 'replacement', equipmentName: 'Ar-condicionado da sala' });
    expect((await verify(c, propertyId)).ok).toBe(true);

    expect((await c.patch(`/api/records/${record.id}`, { title: 'Outro título' })).statusCode).toBe(409);
    expect((await c.patch(`/api/records/${record.id}`, { kind: 'repair', costCents: 100 })).statusCode).toBe(409);
    expect((await c.patch(`/api/records/${record.id}`, { equipmentId: null })).json().record.equipmentId).toBeNull();
  });

  it('manutenção do plano já entra como manutenção, com o equipamento atendido', async () => {
    const { c, propertyId, task } = await setup();
    const ac = await newEquipment(c, propertyId);
    const done = await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today, equipmentId: ac.id });
    expect(done.statusCode).toBe(201);
    const record = (await c.get(`/api/records/${done.json().recordId}`)).json().record as ServiceRecord;
    expect(record).toMatchObject({ kind: 'maintenance', equipmentId: ac.id });

    // Excluir o equipamento mantém o registro, só desfaz o vínculo.
    expect((await c.delete(`/api/equipment/${ac.id}`)).statusCode).toBe(204);
    expect((await c.get(`/api/records/${record.id}`)).json().record).toMatchObject({ equipmentId: null, equipmentName: null });
  });

  it('quem só vê não classifica', async () => {
    const { c, propertyId } = await setup();
    const record = await newRecord(c, propertyId);
    await c.post(`/api/properties/${propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = decodeURIComponent(t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    await viewer.post('/api/invites/accept', { token });
    expect((await viewer.patch(`/api/records/${record.id}`, { kind: 'repair' })).statusCode).toBe(403);
  });

  it('tarefa pausada não recebe execuções até ser reativada', async () => {
    const { c, propertyId } = await setup();
    const task = (
      await c.post(`/api/properties/${propertyId}/tasks`, { title: 'Limpar caixa d’água', intervalValue: 6, intervalUnit: 'month', nextDueDate: today })
    ).json().task;
    const record = (await c.post(`/api/properties/${propertyId}/records`, { title: 'Limpeza', category: 'other', performedOn: today })).json()
      .record;
    expect((await c.patch(`/api/tasks/${task.id}`, { active: false })).statusCode).toBe(200);

    const done = await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today });
    expect(done.statusCode).toBe(409);
    expect(done.json().error.message).toMatch(/pausada/);
    expect((await c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(409);
    expect((await c.get(`/api/tasks/${task.id}`)).json().task.lastDoneOn).toBeNull();

    expect((await c.patch(`/api/tasks/${task.id}`, { active: true })).statusCode).toBe(200);
    expect((await c.post(`/api/records/${record.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);
  });
});
