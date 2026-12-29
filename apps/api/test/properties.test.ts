import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addInterval, defaultFeatures, templatesFor, todayIn } from '@zelo/shared';
import { maintenanceTasks, notifications, users } from '../src/db/schema';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

async function owner(email = validUser.email) {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email });
  return c;
}

async function createHouse(c: Awaited<ReturnType<typeof owner>>, extra: object = {}) {
  const res = await c.post('/api/properties', {
    name: 'Casa da praia',
    kind: 'house',
    city: 'Ubatuba',
    state: 'SP',
    features: defaultFeatures('house'),
    ...extra,
  });
  expect(res.statusCode).toBe(201);
  return res.json().property as { id: string; stats: { total: number; overdue: number }; identity: Record<string, unknown> };
}

describe('imóveis', () => {
  it('cria o imóvel já com o plano de manutenção do catálogo', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const expected = templatesFor('house', defaultFeatures('house')).length;
    expect(property.stats.total).toBe(expected);
    expect(property.stats.overdue).toBe(0);

    const tasks = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks;
    expect(tasks).toHaveLength(expected);
    expect(tasks.some((x: { templateKey: string }) => x.templateKey === 'water_tank_cleaning')).toBe(true);
  });

  it('valida os dados', async () => {
    const c = await owner();
    const res = await c.post('/api/properties', { name: 'X', kind: 'castelo', state: 'ZZ', features: ['nada'] });
    expect(res.statusCode).toBe(400);
    expect(Object.keys(res.json().error.fields)).toEqual(expect.arrayContaining(['name', 'kind', 'state']));
  });

  it('isola imóveis entre contas', async () => {
    const maria = await owner();
    const property = await createHouse(maria);
    const joao = await owner('joao@exemplo.com');

    expect((await joao.get('/api/properties')).json().properties).toHaveLength(0);
    expect((await joao.get(`/api/properties/${property.id}`)).statusCode).toBe(404);
    expect((await joao.get(`/api/properties/${property.id}/tasks`)).statusCode).toBe(404);
    expect((await joao.patch(`/api/properties/${property.id}`, { name: 'Invadida' })).statusCode).toBe(404);
    expect((await joao.post(`/api/properties/${property.id}/trash`, { password: validUser.password })).statusCode).toBe(404);

    const taskId = (await maria.get(`/api/properties/${property.id}/tasks`)).json().tasks[0].id;
    expect((await joao.get(`/api/tasks/${taskId}`)).statusCode).toBe(404);
    expect((await joao.post(`/api/tasks/${taskId}/complete`, { doneOn: today })).statusCode).toBe(404);
    expect((await joao.get('/api/agenda')).json().items).toHaveLength(0);
  });

  it('ao mudar características, cria tarefas novas e pausa as que deixaram de valer', async () => {
    const c = await owner();
    const property = await createHouse(c, { features: ['roof'] });
    const res = await c.patch(`/api/properties/${property.id}`, { features: ['air_conditioning'] });
    expect(res.statusCode).toBe(200);

    const tasks = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks as { templateKey: string }[];
    const keys = tasks.map((x) => x.templateKey);
    expect(keys).toContain('ac_filters');
    expect(keys).not.toContain('gutters_cleaning');

    const all = (await c.get(`/api/properties/${property.id}/tasks?includeInactive=true`)).json().tasks;
    expect(all.find((x: { templateKey: string }) => x.templateKey === 'gutters_cleaning').active).toBe(false);

    // Voltar a marcar reativa a mesma tarefa, sem duplicar.
    await c.patch(`/api/properties/${property.id}`, { features: ['roof', 'air_conditioning'] });
    const again = (await c.get(`/api/properties/${property.id}/tasks?includeInactive=true`)).json().tasks;
    expect(again.filter((x: { templateKey: string }) => x.templateKey === 'gutters_cleaning')).toHaveLength(1);
    expect(again.find((x: { templateKey: string }) => x.templateKey === 'gutters_cleaning').active).toBe(true);
  });

  it('excluir manda para a lixeira: some da lista, mas o plano continua guardado', async () => {
    const c = await owner();
    const property = await createHouse(c);
    expect((await c.post(`/api/properties/${property.id}/trash`, { password: validUser.password })).statusCode).toBe(204);
    expect((await c.get('/api/properties')).json().properties).toHaveLength(0);
    expect((await c.get(`/api/properties/${property.id}/tasks`)).statusCode).toBe(404);
    expect(await t.db.$count(maintenanceTasks, eq(maintenanceTasks.propertyId, property.id))).toBeGreaterThan(0);
  });
});

describe('tarefas', () => {
  it('concluir agenda a próxima a partir do dia em que foi feita, e desfazer volta atrás', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const tasks = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks;
    const tank = tasks.find((x: { templateKey: string }) => x.templateKey === 'water_tank_cleaning');
    const before = tank.nextDueDate;

    const done = await c.post(`/api/tasks/${tank.id}/complete`, { doneOn: today, notes: 'Feito pela Limpa Caixas' });
    expect(done.statusCode).toBe(201);
    expect(done.json().task.nextDueDate).toBe(addInterval(today, 6, 'month'));
    expect(done.json().task.lastDoneOn).toBe(today);

    const detail = (await c.get(`/api/tasks/${tank.id}`)).json();
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0].notes).toBe('Feito pela Limpa Caixas');
    expect(detail.history[0].createdByName).toBe(validUser.name);

    const undo = await c.delete(`/api/tasks/${tank.id}/completions/${done.json().completionId}`);
    expect(undo.statusCode).toBe(204);
    const after = (await c.get(`/api/tasks/${tank.id}`)).json().task;
    expect(after.lastDoneOn).toBeNull();
    // Desfazer devolve a data que a tarefa tinha antes da conclusão.
    expect(after.nextDueDate).toBe(before);
  });

  it('registrar uma execução antiga não muda a próxima data', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const task = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks[0];
    await c.post(`/api/tasks/${task.id}/complete`, { doneOn: today });
    const next = (await c.get(`/api/tasks/${task.id}`)).json().task.nextDueDate;

    await c.post(`/api/tasks/${task.id}/complete`, { doneOn: '2024-01-10' });
    const detail = (await c.get(`/api/tasks/${task.id}`)).json();
    expect(detail.task.nextDueDate).toBe(next);
    expect(detail.history).toHaveLength(2);
  });

  it('recusa conclusão com data futura', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const task = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks[0];
    const res = await c.post(`/api/tasks/${task.id}/complete`, { doneOn: '2999-01-01' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.fields.doneOn).toBeDefined();
  });

  it('cria, edita e exclui tarefa personalizada; tarefas do catálogo só podem ser pausadas', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const created = await c.post(`/api/properties/${property.id}/tasks`, {
      title: 'Trocar lâmpadas do jardim',
      intervalValue: 2,
      intervalUnit: 'year',
      nextDueDate: '2027-03-01',
    });
    expect(created.statusCode).toBe(201);
    const custom = created.json().task;
    expect(custom.category).toBe('other');

    const edited = await c.patch(`/api/tasks/${custom.id}`, { intervalValue: 1, title: 'Trocar lâmpadas externas' });
    expect(edited.json().task).toMatchObject({ intervalValue: 1, title: 'Trocar lâmpadas externas' });
    expect((await c.delete(`/api/tasks/${custom.id}`)).statusCode).toBe(204);

    const catalogTask = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks[0];
    expect((await c.delete(`/api/tasks/${catalogTask.id}`)).statusCode).toBe(400);
    const paused = await c.patch(`/api/tasks/${catalogTask.id}`, { active: false });
    expect(paused.json().task.active).toBe(false);
  });
});

describe('agenda e resumo', () => {
  it('projeta ocorrências futuras e separa atrasadas', async () => {
    const c = await owner();
    const property = await createHouse(c, { features: ['air_conditioning'] });
    const filters = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks.find(
      (x: { templateKey: string }) => x.templateKey === 'ac_filters',
    );
    // Força a tarefa mensal a estar atrasada.
    await c.patch(`/api/tasks/${filters.id}`, { nextDueDate: '2020-01-01' });

    const agenda = (await c.get('/api/agenda?months=6')).json();
    const occurrences = agenda.items.filter((i: { taskId: string }) => i.taskId === filters.id);
    expect(occurrences[0]).toMatchObject({ dueDate: '2020-01-01', status: 'overdue', projected: false });
    expect(occurrences.length).toBeGreaterThanOrEqual(6);
    expect(occurrences.slice(1).every((i: { projected: boolean }) => i.projected)).toBe(true);

    const overview = (await c.get('/api/overview')).json();
    expect(overview.propertyCount).toBe(1);
    expect(overview.totals.overdue).toBe(1);
    expect(overview.overdue[0].title).toBe(filters.title);
  });
});

describe('lembretes', () => {
  async function setup() {
    const c = await owner();
    const property = await createHouse(c, { features: [] });
    const tasks = (await c.get(`/api/properties/${property.id}/tasks`)).json().tasks;
    await c.patch(`/api/tasks/${tasks[0].id}`, { nextDueDate: '2020-01-01' });
    await t.db.update(maintenanceTasks).set({ nextDueDate: '2999-01-01' }).where(eq(maintenanceTasks.id, tasks[1].id));
    return { c, overdueTask: tasks[0] };
  }

  it('avisa uma única vez e manda um e-mail por pessoa', async () => {
    const { c } = await setup();
    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    t.mailer.outbox.length = 0;

    const first = await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(first.created).toBeGreaterThanOrEqual(1);
    expect(first.emailed).toBe(1);
    expect(t.mailer.outbox).toHaveLength(1);
    expect(t.mailer.outbox[0]!.subject).toMatch(/atrasad/);

    const second = await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(second.created).toBe(0);
    expect(t.mailer.outbox).toHaveLength(1);

    const list = (await c.get('/api/notifications')).json();
    expect(list.unread).toBe(first.created);
    await c.post('/api/notifications/read-all');
    expect((await c.get('/api/notifications')).json().unread).toBe(0);
  });

  it('não manda e-mail para quem desativou ou não confirmou o e-mail', async () => {
    const { c } = await setup();
    t.mailer.outbox.length = 0;
    const config = (await t.appPromise).config;

    const unverified = await runReminderScan({ db: t.db, mailer: t.mailer, config });
    expect(unverified.created).toBeGreaterThanOrEqual(1);
    expect(t.mailer.outbox).toHaveLength(0);

    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    const prefs = await c.patch('/api/account/preferences', { emailReminders: false });
    expect(prefs.json().user.emailReminders).toBe(false);
    await runReminderScan({ db: t.db, mailer: t.mailer, config });
    expect(t.mailer.outbox).toHaveLength(0);
    // O aviso continua disponível dentro do app.
    expect((await c.get('/api/notifications')).json().unread).toBeGreaterThanOrEqual(1);
  });

  it('concluir a tarefa marca o aviso como lido', async () => {
    const { c, overdueTask } = await setup();
    const config = (await t.appPromise).config;
    await runReminderScan({ db: t.db, mailer: t.mailer, config });
    await c.post(`/api/tasks/${overdueTask.id}/complete`, { doneOn: today });
    const rows = await t.db.select().from(notifications).where(eq(notifications.taskId, overdueTask.id));
    expect(rows.every((r) => r.readAt !== null)).toBe(true);
  });
});

describe('identificação do imóvel', () => {
  it('guarda endereço, registro e características, e edita um campo sem mexer nos outros', async () => {
    const c = await owner();
    const property = await createHouse(c, {
      street: 'Rua Fradique Coutinho',
      streetNumber: '1200',
      complement: 'apto 82',
      neighborhood: 'Pinheiros',
      postalCode: '05416001',
      registryNumber: '123.456',
      registryOffice: '10º Registro de Imóveis de São Paulo',
      municipalTaxId: '012.345.6789-0',
      privateAreaM2: 72.45,
      bedrooms: 2,
      bathrooms: 2,
      parkingSpaces: 1,
      builderName: 'Construtora Exemplo',
    });
    expect(property.identity).toMatchObject({
      postalCode: '05416-001',
      privateAreaM2: 72.45,
      landAreaM2: null,
      bedrooms: 2,
      developmentName: null,
    });

    const patched = (await c.patch(`/api/properties/${property.id}`, { bedrooms: 3, complement: '' })).json().property;
    expect(patched.identity).toMatchObject({ bedrooms: 3, complement: null, street: 'Rua Fradique Coutinho', privateAreaM2: 72.45 });
    expect((await c.get(`/api/properties/${property.id}`)).json().property.identity.registryNumber).toBe('123.456');
  });

  it('valida CEP, áreas e contagens', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const bad = async (body: object, field: string) => {
      const res = await c.patch(`/api/properties/${property.id}`, body);
      expect(res.statusCode).toBe(400);
      expect(Object.keys(res.json().error.fields ?? {})).toContain(field);
    };
    await bad({ postalCode: '0541-600' }, 'postalCode');
    await bad({ privateAreaM2: -3 }, 'privateAreaM2');
    await bad({ privateAreaM2: 72.456 }, 'privateAreaM2');
    await bad({ bedrooms: 2.5 }, 'bedrooms');
    await bad({ parkingSpaces: 120 }, 'parkingSpaces');
    expect((await c.patch(`/api/properties/${property.id}`, { postalCode: '' })).json().property.identity.postalCode).toBeNull();
  });

  it('resume a completude do passaporte e só diz "em dia" com histórico', async () => {
    const c = await owner();
    const property = await createHouse(c);
    type Summary = {
      stats: { records: number };
      passport: { percent: number; items: { key: string; score: number; missing: string | null }[] };
    };
    const get = async () => (await c.get(`/api/properties/${property.id}`)).json().property as Summary;
    const item = (s: Summary, key: string) => s.passport.items.find((i) => i.key === key)!;
    const PDF = new TextEncoder().encode('%PDF-1.4\n%passaporte\n');

    let s = (property as unknown as Summary);
    expect(s.passport.percent).toBe(0);
    expect(s.stats.records).toBe(0);

    await c.patch(`/api/properties/${property.id}`, { street: 'Rua das Flores', postalCode: '11680-000', privateAreaM2: 120 });
    const deed = (await c.post(`/api/properties/${property.id}/documents`, { type: 'deed', title: 'Escritura' })).json().document;
    await c.post(`/api/properties/${property.id}/documents`, { type: 'occupancy', title: 'Habite-se' });
    const up = await c.upload(`/api/properties/${property.id}/attachments?documentId=${deed.id}`, PDF, 'escritura.pdf');
    expect(up.statusCode, up.body).toBe(201);
    const heater = (await c.post(`/api/properties/${property.id}/equipment`, { name: 'Aquecedor', category: 'gas' })).json().equipment;
    await c.post(`/api/properties/${property.id}/equipment`, { name: 'Bomba', category: 'hydraulic' });
    await c.upload(`/api/properties/${property.id}/attachments?equipmentId=${heater.id}`, PDF, 'nota.pdf');
    const rec = (
      await c.post(`/api/properties/${property.id}/records`, { title: 'Limpeza', category: 'hydraulic', performedOn: today })
    ).json().record;
    const voided = (
      await c.post(`/api/properties/${property.id}/records`, { title: 'Errado', category: 'other', performedOn: today })
    ).json().record;
    expect((await c.delete(`/api/records/${voided.id}`)).statusCode).toBe(204);
    await c.upload(`/api/properties/${property.id}/attachments?recordId=${rec.id}`, PDF, 'recibo.pdf');

    s = await get();
    expect(s.stats.records).toBe(1);
    expect(item(s, 'address').score).toBe(1);
    expect(item(s, 'registry_data').score).toBe(0);
    expect(item(s, 'doc_registry').score).toBe(1);
    expect(item(s, 'doc_occupancy')).toMatchObject({ score: 0.5, missing: 'Falta anexar o arquivo.' });
    expect(item(s, 'doc_floor_plan').score).toBe(0);
    expect(item(s, 'equipment')).toMatchObject({ score: 0.5, missing: '1 equipamento sem arquivo.' });
    expect(item(s, 'records')).toMatchObject({ score: 1, missing: null });
    // Endereço, matrícula, dados conferidos, ambientes, 3 documentos, equipamentos, serviços,
    // seguro e vistoria: (1 + 0 + 0 + 0 + 1 + 0.5 + 0 + 0.5 + 1 + 0 + 0) / 11
    expect(s.passport.items).toHaveLength(11);
    expect(s.passport.percent).toBe(36);

    // Serviço selado sem comprovante: ainda dá para completar, com um anexo complementar.
    const late = (
      await c.post(`/api/properties/${property.id}/records`, { title: 'Pintura', category: 'finishes', performedOn: today })
    ).json().record;
    await c.post(`/api/records/${late.id}/seal`);
    s = await get();
    expect(item(s, 'records')).toMatchObject({ score: 0.5, missing: '1 serviço sem comprovante.' });
    const extra = await c.upload(`/api/properties/${property.id}/attachments?recordId=${late.id}`, PDF, 'recibo-pintura.pdf');
    expect(extra.statusCode, extra.body).toBe(201);
    s = await get();
    expect(item(s, 'records')).toMatchObject({ score: 1, missing: null });

    // A lista de imóveis traz o mesmo resumo.
    const listed = (await c.get('/api/properties')).json().properties[0] as Summary;
    expect(listed.passport).toEqual(s.passport);
  });

  it('passaporte: ambientes, seguro, reforma técnica, vistoria e dados conferidos só pelo dono', async () => {
    const c = await owner();
    const property = await createHouse(c);
    const p = `/api/properties/${property.id}`;
    type Summary = { dataConfirmedAt: string | null; passport: { items: { key: string; score: number; missing: string | null }[] } };
    const item = (s: Summary, key: string) => s.passport.items.find((i) => i.key === key);
    const get = async (client = c) => (await client.get(p)).json().property as Summary;

    let s = await get();
    expect(item(s, 'data_confirmed')).toMatchObject({ score: 0, missing: 'Confira os dados do imóvel e confirme.' });
    expect(item(s, 'renovations_art')).toBeUndefined();

    await c.post(`${p}/rooms`, { name: 'Sala', kind: 'living' });
    await c.post(`${p}/policies`, { insurer: 'Porto Seguro', startsOn: addInterval(today, -1, 'month'), endsOn: addInterval(today, 1, 'year') });
    await c.post(`${p}/renovations`, { title: 'Quadro de luz', category: 'electrical', status: 'in_progress' });
    await c.post(`${p}/renovations`, { title: 'Pintura', category: 'finishes', status: 'in_progress' });
    const confirmed = await c.post(`${p}/confirm-data`);
    expect(confirmed.statusCode).toBe(200);
    s = confirmed.json().property;
    expect(s.dataConfirmedAt).toEqual(expect.any(String));
    expect(item(s, 'data_confirmed')!.score).toBe(1);
    expect(item(s, 'rooms')!.score).toBe(1);
    expect(item(s, 'insurance')!.score).toBe(1);
    // Só a reforma elétrica conta, e ela está sem ART.
    expect(item(s, 'renovations_art')).toMatchObject({ score: 0, missing: '1 reforma sem o número da ART ou RRT.' });
    expect(item(s, 'inspection')!.score).toBe(0);

    // Quem não é dono não confere.
    const other = await owner('outra@exemplo.com');
    t.mailer.outbox.length = 0;
    expect((await c.post(`${p}/invites`, { email: 'outra@exemplo.com', role: 'editor' })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    expect((await other.post('/api/invites/accept', { token })).statusCode).toBe(200);
    expect((await other.post(`${p}/confirm-data`)).statusCode).toBe(403);
    expect(item(await get(other), 'insurance')!.score).toBe(1);
  });
});
