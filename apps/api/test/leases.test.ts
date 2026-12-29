import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  monthOf,
  todayIn,
  type AppNotification,
  type FinanceOverview,
  type InspectionDetail,
  type LeaseDetail,
  type TenancyView,
} from '@zelo/shared';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string, name = 'Pessoa') {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email, name })).statusCode).toBe(201);
  return c;
}

/** Dona com imóvel alugado: dois ambientes, um contrato que começou há 3 meses e o inquilino já dentro. */
async function rented() {
  const owner = await account('dona@exemplo.com', 'Dona Ana');
  const propertyId = (await owner.post('/api/properties', { name: 'Apto', kind: 'apartment', features: [] })).json().property.id as string;
  await owner.patch(`/api/properties/${propertyId}`, { registryNumber: '12345', street: 'Rua A', streetNumber: '10' });
  await owner.post(`/api/properties/${propertyId}/rooms`, { name: 'Sala', kind: 'living' });
  await owner.post(`/api/properties/${propertyId}/rooms`, { name: 'Banheiro', kind: 'bathroom' });
  const start = addMonths(today, -3);
  const res = await owner.post(`/api/properties/${propertyId}/leases`, {
    tenantName: 'Lia Costa',
    tenantEmail: 'lia@exemplo.com',
    startsOn: start,
    endsOn: addMonths(start, 30),
    firstDueOn: addDays(start, 5),
    rentCents: 250000,
    adjustmentIndex: 'igpm',
    guaranteeKind: 'deposit',
    guaranteeCents: 750000,
  });
  expect(res.statusCode, res.body).toBe(201);
  const lease = res.json().lease as LeaseDetail;

  const tenant = await account('lia@exemplo.com', 'Lia Costa');
  t.mailer.outbox.length = 0;
  expect((await owner.post(`/api/leases/${lease.id}/invite`, { email: 'lia@exemplo.com' })).statusCode).toBe(201);
  const mail = t.mailer.outbox.at(-1)!;
  expect(mail.subject).toMatch(/convidou você/);
  expect((await tenant.post('/api/invites/accept', { token: tokenFromEmail(mail.text) })).statusCode).toBe(200);
  return { owner, tenant, propertyId, lease };
}

const getLease = async (c: Client, id: string) => (await c.get(`/api/leases/${id}`)).json().lease as LeaseDetail;
const scan = async (now?: Date) => runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config }, now);
const notices = async (c: Client) => (await c.get('/api/notifications?limit=50')).json().notifications as AppNotification[];

describe('locação', () => {
  it('o inquilino entra pelo convite do contrato e vê só o manual, as tarefas dele e o contrato', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    expect((await getLease(owner, lease.id)).access).toMatchObject({ status: 'active', name: 'Lia Costa' });

    // O imóvel aparece para ele com o endereço, sem a matrícula, o passaporte e as pessoas.
    const summary = (await tenant.get(`/api/properties/${propertyId}`)).json().property;
    expect(summary).toMatchObject({ role: 'tenant', memberCount: 0, identity: { street: 'Rua A', registryNumber: null } });
    expect(summary.stats.total).toBe(0);

    // O que é do dono fica fora: finanças, documentos, histórico, seguros, reformas, pessoas, plano, contratos.
    for (const path of ['finance/overview', 'documents', 'records', 'insurance', 'renovations', 'members', 'tasks', 'leases', 'inspections', 'dossiers']) {
      const res = await tenant.get(`/api/properties/${propertyId}/${path}`);
      expect([403, 404], `${path} → ${res.statusCode}`).toContain(res.statusCode);
    }
    expect((await tenant.get(`/api/leases/${lease.id}`)).statusCode).toBe(403);
    expect((await tenant.get(`/api/properties/${propertyId}/rooms`)).statusCode).toBe(200);

    // A divisão do plano é do proprietário; o inquilino passa a ver (e ser avisado de) só as dele.
    const tasks = (await owner.get(`/api/properties/${propertyId}/tasks`)).json().tasks as { id: string; title: string }[];
    expect(tasks.length).toBeGreaterThan(2);
    expect((await tenant.put(`/api/properties/${propertyId}/tenant-duties`, { tenantTaskIds: [tasks[0]!.id] })).statusCode).toBe(403);
    expect((await owner.put(`/api/properties/${propertyId}/tenant-duties`, { tenantTaskIds: [tasks[0]!.id] })).statusCode).toBe(200);
    const tenancy = (await tenant.get(`/api/properties/${propertyId}/tenancy`)).json().tenancy as TenancyView;
    expect(tenancy.tasks.map((x) => x.id)).toEqual([tasks[0]!.id]);
    expect(tenancy.lease).toMatchObject({ rentCents: 250000, guaranteeKind: 'deposit', adjustmentIndex: 'igpm' });
    expect((await tenant.get(`/api/properties/${propertyId}`)).json().property.stats.total).toBe(1);
    const agenda = (await tenant.get(`/api/agenda?from=${today}&to=${addMonths(today, 24)}`)).json();
    expect(new Set((agenda.items as { taskId: string }[]).map((i) => i.taskId))).toEqual(new Set([tasks[0]!.id]));

    // Equipamento como manual: sem os serviços e o que custaram; a nota de um serviço não abre.
    const equipmentId = (await owner.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor', category: 'hydraulic' })).json().equipment.id;
    const manual = (await owner.upload(`/api/properties/${propertyId}/attachments?equipmentId=${equipmentId}`, JPEG, 'manual.jpg')).json().attachment.id;
    const recordId = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca', category: 'hydraulic', performedOn: today, costCents: 90000, equipmentId })
    ).json().record.id;
    const receipt = (await owner.upload(`/api/properties/${propertyId}/attachments?recordId=${recordId}`, JPEG, 'nota.jpg')).json().attachment.id;
    const eq = (await tenant.get(`/api/equipment/${equipmentId}`)).json();
    expect(eq.records).toEqual([]);
    expect(eq.equipment.services).toMatchObject({ count: 0, totalCents: 0 });
    expect((await tenant.get(`/api/attachments/${manual}`)).statusCode).toBe(200);
    expect((await tenant.get(`/api/attachments/${receipt}`)).statusCode).toBe(404);
    expect((await tenant.upload(`/api/properties/${propertyId}/attachments?equipmentId=${equipmentId}`, JPEG, 'x.jpg')).statusCode).toBe(403);

    // O papel do inquilino não muda pela tela de pessoas.
    const tenantId = (await tenant.get('/api/auth/me')).json().user.id;
    expect((await owner.patch(`/api/properties/${propertyId}/members/${tenantId}`, { role: 'editor' })).statusCode).toBe(409);
  });

  it('o inquilino marca como feitas só as tarefas dele, sem valor nem prestador; entra no histórico do dono', async () => {
    const { owner, tenant, propertyId } = await rented();
    const tasks = (await owner.get(`/api/properties/${propertyId}/tasks`)).json().tasks as { id: string; title: string; nextDueDate: string }[];
    const [mine, theirs] = tasks;
    await owner.put(`/api/properties/${propertyId}/tenant-duties`, { tenantTaskIds: [mine!.id] });

    expect((await tenant.post(`/api/tasks/${theirs!.id}/complete`, { doneOn: today })).statusCode).toBe(403);
    expect((await tenant.post(`/api/tasks/${mine!.id}/complete`, { doneOn: today, costCents: 5000 })).statusCode).toBe(400);
    const done = await tenant.post(`/api/tasks/${mine!.id}/complete`, { doneOn: today, notes: 'Filtro lavado.' });
    expect(done.statusCode, done.body).toBe(201);
    expect(done.json().task.lastDoneOn).toBe(today);

    // O dono vê o serviço no histórico, registrado pela inquilina e sem valor.
    const records = (await owner.get(`/api/properties/${propertyId}/records`)).json().records as {
      id: string;
      title: string;
      costCents: number | null;
      createdByName?: string | null;
    }[];
    const rec = records.find((r) => r.id === done.json().recordId)!;
    expect(rec).toMatchObject({ title: mine!.title, costCents: null });
    // A inquilina vê a próxima data, mas continua sem o histórico.
    const tenancy = (await tenant.get(`/api/properties/${propertyId}/tenancy`)).json().tenancy;
    expect(tenancy.tasks[0].nextDueDate > today).toBe(true);
    expect((await tenant.get(`/api/properties/${propertyId}/records`)).statusCode).toBe(403);
  });

  it('o inquilino abre e acompanha só as próprias solicitações, sem orçamentos', async () => {
    const { owner, tenant, propertyId } = await rented();
    const mine = await tenant.post(`/api/properties/${propertyId}/issues`, {
      title: 'Chuveiro não esquenta',
      category: 'electrical',
      providerId: '00000000-0000-4000-8000-000000000000',
      status: 'in_progress',
    });
    expect(mine.statusCode, mine.body).toBe(201);
    const issue = mine.json().issue;
    expect(issue).toMatchObject({ status: 'open', provider: null });
    const ownerIssue = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Pintura da fachada' })).json().issue.id;

    // O dono vê e cuida; o inquilino é avisado.
    expect((await notices(owner)).some((n) => n.issueId === issue.id && n.kind === 'issue_update')).toBe(true);
    const quote = await owner.post(`/api/issues/${issue.id}/quotes`, { amountCents: 35000, description: 'Troca da resistência' });
    expect(quote.statusCode, quote.body).toBe(201);
    await owner.post(`/api/issues/${issue.id}/notes`, { text: 'O técnico vem na sexta.' });

    const list = (await tenant.get(`/api/properties/${propertyId}/issues`)).json().issues as { id: string; quotes: { count: number } }[];
    expect(list.map((i) => i.id)).toEqual([issue.id]);
    expect(list[0]!.quotes.count).toBe(0);
    const detail = (await tenant.get(`/api/issues/${issue.id}`)).json().issue;
    expect(detail.quoteList).toEqual([]);
    expect(detail.events.map((e: { action: string }) => e.action)).not.toContain('quote_added');
    expect(detail.events.some((e: { action: string; data: { text?: string } }) => e.action === 'note' && e.data.text === 'O técnico vem na sexta.')).toBe(true);
    expect((await tenant.get('/api/issues')).json().issues.map((i: { id: string }) => i.id)).toEqual([issue.id]);
    expect((await notices(tenant)).some((n) => n.issueId === issue.id)).toBe(true);
    expect((await notices(tenant)).some((n) => n.issueId === ownerIssue)).toBe(false);

    // A do dono não existe para ele; orçamento, aprovação e conclusão também não são com ele.
    expect((await tenant.get(`/api/issues/${ownerIssue}`)).statusCode).toBe(404);
    expect((await tenant.post(`/api/issues/${issue.id}/quotes`, { amountCents: 100, description: 'Mais barato' })).statusCode).toBe(403);
    expect((await tenant.post(`/api/issues/${issue.id}/complete`)).statusCode).toBe(403);
    expect((await tenant.patch(`/api/issues/${issue.id}`, { status: 'in_progress' })).statusCode).toBe(403);
    expect((await tenant.patch(`/api/issues/${issue.id}`, { description: 'Desde ontem.' })).statusCode).toBe(200);
    expect((await tenant.post(`/api/issues/${issue.id}/notes`, { text: 'Pode ser de manhã.' })).statusCode).toBe(201);
    expect((await tenant.upload(`/api/properties/${propertyId}/attachments?issueId=${issue.id}`, JPEG, 'foto.jpg')).statusCode).toBe(201);
    expect((await tenant.upload(`/api/properties/${propertyId}/attachments?issueId=${ownerIssue}`, JPEG, 'foto.jpg')).statusCode).toBe(403);
  });

  it('aluguel marcado à mão: entra no financeiro, avisa quando atrasa e não cobra nada', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    const months = (await getLease(owner, lease.id)).months;
    // Do mês seguinte (o próximo vencimento) ao primeiro, mais recentes primeiro.
    expect(months[0]!.status).toBe('pending');
    const overdue = months.filter((m) => m.status === 'overdue');
    expect(overdue.length).toBeGreaterThanOrEqual(2);

    const first = overdue.at(-1)!;
    const receive = (body: object) => owner.post(`/api/leases/${lease.id}/rent`, body);
    expect((await receive({ month: first.month, amountCents: 250000, receivedOn: addDays(today, 1) })).statusCode).toBe(400);
    expect((await receive({ month: '2001-01', amountCents: 250000, receivedOn: today })).statusCode).toBe(400);
    expect((await receive({ month: first.month, amountCents: 245000, receivedOn: first.dueOn })).statusCode).toBe(201);
    expect((await receive({ month: first.month, amountCents: 245000, receivedOn: first.dueOn })).statusCode).toBe(409);
    expect((await tenant.post(`/api/leases/${lease.id}/rent`, { month: first.month, amountCents: 1, receivedOn: today })).statusCode).toBe(403);

    const after = await getLease(owner, lease.id);
    expect(after.months.find((m) => m.month === first.month)).toMatchObject({ status: 'received', received: { amountCents: 245000 } });
    expect(after.rent.receivedCents).toBe(245000);
    const fin = (await owner.get(`/api/properties/${propertyId}/finance/overview?year=${first.dueOn.slice(0, 4)}`)).json().overview as FinanceOverview;
    expect(fin.totals.receivedCents).toBe(245000);
    const csv = (await owner.get(`/api/properties/${propertyId}/finance/export.csv?year=${first.dueOn.slice(0, 4)}`)).body;
    expect(csv).toMatch(/Aluguel recebido;Aluguel;/);

    // Aviso de aluguel não marcado, um por mês, para quem cuida do contrato; o inquilino não recebe.
    await scan();
    const rentNotices = (await notices(owner)).filter((n) => n.kind === 'rent_overdue');
    expect(rentNotices.length).toBeGreaterThanOrEqual(1);
    expect(rentNotices.every((n) => n.leaseId === lease.id && n.title === 'Lia Costa')).toBe(true);
    expect((await notices(tenant)).some((n) => n.kind === 'rent_overdue' || n.kind.startsWith('bill') || n.kind.startsWith('document'))).toBe(false);
    // Marcar como recebido apaga o aviso daquele mês.
    const noticed = overdue.find((m) => rentNotices.some((n) => n.dueDate === m.dueOn))!;
    await receive({ month: noticed.month, amountCents: 250000, receivedOn: today });
    expect((await notices(owner)).find((n) => n.kind === 'rent_overdue' && n.dueDate === noticed.dueOn)!.readAt).not.toBeNull();

    // O inquilino vê os meses (recebido ou não), mas nada do financeiro.
    const tenancy = (await tenant.get(`/api/properties/${propertyId}/tenancy`)).json().tenancy as TenancyView;
    expect(tenancy.lease.months.find((m) => m.month === first.month)!.status).toBe('received');

    // Reajuste a partir de um mês; desfazer o recebido.
    const next = monthOf(addMonths(today, 1));
    expect((await owner.post(`/api/leases/${lease.id}/adjust`, { fromMonth: next, rentCents: 262500 })).statusCode).toBe(200);
    const adjusted = await getLease(owner, lease.id);
    expect(adjusted.months.find((m) => m.month === next)!.expectedCents).toBe(262500);
    expect((await owner.delete(`/api/leases/${lease.id}/rent/${first.month}`)).statusCode).toBe(200);
    expect((await getLease(owner, lease.id)).months.find((m) => m.month === first.month)!.status).toBe('overdue');
  });

  it('encerrar a locação tira o acesso do inquilino e deixa o contrato no histórico', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    await owner.post(`/api/leases/${lease.id}/rent`, { month: monthOf(lease.firstDueOn), amountCents: 250000, receivedOn: today });
    expect((await owner.delete(`/api/leases/${lease.id}`)).statusCode).toBe(409);
    expect((await owner.post(`/api/leases/${lease.id}/end`, { endedOn: today, reason: 'Fim do contrato' })).statusCode).toBe(200);
    expect((await tenant.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
    const ended = await getLease(owner, lease.id);
    expect(ended).toMatchObject({ status: 'ended', endedOn: today, access: { status: 'none' }, nextAdjustmentOn: null });
    expect((await owner.post(`/api/leases/${lease.id}/end`, { endedOn: today })).statusCode).toBe(409);
    // Um contrato novo pode começar.
    const again = await owner.post(`/api/properties/${propertyId}/leases`, { tenantName: 'Outro', startsOn: today, firstDueOn: today, rentCents: 1000 });
    expect(again.statusCode).toBe(201);
    expect(
      (await owner.post(`/api/properties/${propertyId}/leases`, { tenantName: 'Mais um', startsOn: today, firstDueOn: today, rentCents: 1000 })).statusCode,
    ).toBe(409);
  });

  it('vender um imóvel alugado: o contrato e o inquilino passam ao comprador, os aluguéis do vendedor não', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    await owner.post(`/api/leases/${lease.id}/rent`, { month: monthOf(lease.firstDueOn), amountCents: 250000, receivedOn: today });
    const prep = (await owner.get(`/api/properties/${propertyId}/transfer`)).json().preparation;
    expect(prep.lease).toMatchObject({ tenantName: 'Lia Costa', tenantHasAccess: true });

    const buyer = await account('comprador@exemplo.com', 'Caio');
    t.mailer.outbox.length = 0;
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com' })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    expect((await tenant.get(`/api/properties/${propertyId}/tenancy`)).statusCode).toBe(200);
    const seen = await getLease(buyer, lease.id);
    expect(seen.access.status).toBe('active');
    expect(seen.rent.receivedCents).toBe(0);
    // O calendário do comprador começa no mês da compra.
    expect(seen.months.at(-1)!.month).toBe(monthOf(today));
  });

  it('o inquilino compra o imóvel: vira dono e a locação acaba na compra, com o motivo', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    t.mailer.outbox.length = 0;
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'lia@exemplo.com' })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const accepted = await tenant.post('/api/invites/accept', { token, confirmTransfer: true });
    expect(accepted.statusCode, accepted.body).toBe(200);

    expect((await tenant.get(`/api/properties/${propertyId}`)).json().property.role).toBe('owner');
    expect((await tenant.get(`/api/properties/${propertyId}/tenancy`)).statusCode).toBe(403);
    const ended = await getLease(tenant, lease.id);
    expect(ended).toMatchObject({ status: 'ended', endedOn: today, endReason: 'O inquilino comprou o imóvel.' });
    // Pode alugar de novo para outra pessoa.
    const next = await tenant.post(`/api/properties/${propertyId}/leases`, { tenantName: 'Outro', startsOn: today, firstDueOn: today, rentCents: 1000 });
    expect(next.statusCode).toBe(201);
  });
});

describe('vistoria', () => {
  it('por ambiente, com fotos e impressão digital; o inquilino dá ciência; a de saída compara com a de entrada', async () => {
    const { owner, tenant, propertyId, lease } = await rented();
    const created = await owner.post(`/api/properties/${propertyId}/inspections`, {
      kind: 'move_in',
      leaseId: lease.id,
      performedOn: today,
      inspectorName: 'Dona Ana',
    });
    expect(created.statusCode, created.body).toBe(201);
    let v = created.json().inspection as InspectionDetail;
    // Itens sugeridos por ambiente e os gerais (chaves, medidores).
    expect(new Set(v.items.map((i) => i.roomName))).toEqual(new Set(['Sala', 'Banheiro', 'Geral']));
    expect(v.items.some((i) => i.roomName === 'Banheiro' && i.label === 'Box')).toBe(true);

    // O inquilino não vê o rascunho.
    expect((await tenant.get(`/api/inspections/${v.id}`)).statusCode).toBe(404);
    expect((await owner.post(`/api/inspections/${v.id}/finalize`)).statusCode).toBe(409);

    const box = v.items.find((i) => i.label === 'Box')!;
    expect((await owner.upload(`/api/properties/${propertyId}/attachments?inspectionItemId=${box.id}`, JPEG, 'box.jpg')).statusCode).toBe(201);
    expect((await tenant.upload(`/api/properties/${propertyId}/attachments?inspectionItemId=${box.id}`, JPEG, 'box.jpg')).statusCode).toBe(403);
    for (const item of v.items) {
      const body = item.id === box.id ? { condition: 'fair', notes: 'Vidro com risco no canto.' } : { condition: 'good' };
      expect((await owner.patch(`/api/inspection-items/${item.id}`, body)).statusCode).toBe(200);
    }
    expect((await owner.post(`/api/inspections/${v.id}/items`, { roomName: 'Geral', label: 'Controle do portão' })).statusCode).toBe(201);
    expect((await owner.post(`/api/inspections/${v.id}/finalize`)).statusCode).toBe(409);
    v = (await owner.get(`/api/inspections/${v.id}`)).json().inspection;
    await owner.patch(`/api/inspection-items/${v.items.find((i) => i.label === 'Controle do portão')!.id}`, { condition: 'na' });

    const done = await owner.post(`/api/inspections/${v.id}/finalize`);
    expect(done.statusCode, done.body).toBe(200);
    v = done.json().inspection;
    expect(v).toMatchObject({ status: 'done', photoCount: 1, reopenable: true });
    expect(v.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    // Finalizada, nada muda: nem item, nem foto.
    expect((await owner.patch(`/api/inspection-items/${box.id}`, { condition: 'damaged' })).statusCode).toBe(409);
    expect((await owner.upload(`/api/properties/${propertyId}/attachments?inspectionItemId=${box.id}`, JPEG, 'b.jpg')).statusCode).toBe(409);
    const photoId = v.items.find((i) => i.id === box.id)!.attachments[0]!.id;
    expect((await owner.delete(`/api/attachments/${photoId}`)).statusCode).toBe(409);

    const pdf = await owner.get(`/api/inspections/${v.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

    // O inquilino vê a finalizada, a foto dela e dá ciência (com ressalva); depois disso não reabre.
    expect((await tenant.get(`/api/inspections/${v.id}`)).statusCode).toBe(200);
    expect((await tenant.get(`/api/attachments/${photoId}`)).statusCode).toBe(200);
    expect((await tenant.get(`/api/properties/${propertyId}/tenancy`)).json().tenancy.inspections).toHaveLength(1);
    expect((await owner.post(`/api/inspections/${v.id}/ack`, {})).statusCode).toBe(403);
    expect((await tenant.post(`/api/inspections/${v.id}/ack`, { note: 'O box já tinha o risco.' })).statusCode).toBe(200);
    expect((await tenant.post(`/api/inspections/${v.id}/ack`, {})).statusCode).toBe(409);
    expect((await owner.post(`/api/inspections/${v.id}/reopen`)).statusCode).toBe(409);

    // A de saída nasce com os mesmos itens e aponta a de entrada.
    const out = (await owner.post(`/api/properties/${propertyId}/inspections`, { kind: 'move_out', leaseId: lease.id, performedOn: today })).json()
      .inspection as InspectionDetail;
    expect(out.items.map((i) => [i.roomName, i.label])).toEqual(v.items.map((i) => [i.roomName, i.label]));
    expect(out.items.every((i) => i.condition === null)).toBe(true);
    expect(out.compareWithId).toBe(v.id);
    expect((await owner.delete(`/api/inspections/${out.id}`)).statusCode).toBe(204);
    expect((await owner.delete(`/api/inspections/${v.id}`)).statusCode).toBe(409);
  });
});
