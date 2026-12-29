import { describe, expect, it } from 'vitest';
import { defaultFeatures, todayIn, type BuildingUnit, type UnitBuildingState } from '@zelo/shared';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  return c;
}

async function invite(from: Client, propertyId: string, email: string, role: string, to: Client) {
  t.mailer.outbox.length = 0;
  expect((await from.post(`/api/properties/${propertyId}/invites`, { email, role })).statusCode).toBe(201);
  const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
  expect((await to.post('/api/invites/accept', { token })).statusCode).toBe(200);
}

const pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

async function setup() {
  const sindica = await account('sindica@exemplo.com', 'Sônia Síndica');
  const ana = await account('ana@exemplo.com', 'Ana Moradora');
  const buildingId = (
    await sindica.post('/api/properties', { name: 'Edifício Jardim', kind: 'building', features: defaultFeatures('building') })
  ).json().property.id as string;
  const unitId = (await ana.post('/api/properties', { name: 'Meu apê', kind: 'apartment', features: defaultFeatures('apartment') })).json()
    .property.id as string;
  const created = await sindica.post(`/api/properties/${buildingId}/units`, {
    units: [
      { label: 'Apto 11', floor: '1º' },
      { label: 'Apto 12', floor: '1º' },
    ],
  });
  expect(created.statusCode).toBe(201);
  const units = created.json().units as BuildingUnit[];
  return { sindica, ana, buildingId, unitId, units };
}

async function linkWithCode(sindica: Client, owner: Client, unitRowId: string, unitPropertyId: string) {
  const code = (await sindica.post(`/api/building-units/${unitRowId}/code`)).json().code as string;
  // Do jeito que a pessoa digitar: minúsculas, com hífen.
  const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase();
  const res = await owner.post(`/api/properties/${unitPropertyId}/building/link`, { code: typed });
  expect(res.statusCode, res.body).toBe(200);
  return code;
}

describe('edifícios', () => {
  it('o edifício tem o plano das áreas comuns e não é vendido nem alugado', async () => {
    const { sindica, buildingId } = await setup();
    const p = `/api/properties/${buildingId}`;
    const keys = ((await sindica.get(`${p}/tasks`)).json().tasks as { templateKey: string }[]).map((x) => x.templateKey);
    expect(keys).toEqual(expect.arrayContaining(['elevator_service', 'reservoir_cleaning', 'spda_inspection', 'building_inspection']));
    expect(keys).not.toContain('drains_cleaning');

    expect((await sindica.post(`${p}/transfer`, { email: 'outra@exemplo.com' })).statusCode).toBe(400);
    expect(
      (await sindica.post(`${p}/leases`, { tenantName: 'Lia', startsOn: today, firstDueOn: today, rentCents: 100 })).statusCode,
    ).toBe(400);
    expect((await sindica.patch(p, { kind: 'apartment' })).statusCode).toBe(400);
  });

  it('liga a unidade por código de uso único, sem o edifício ver nada da unidade', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    // Antes de ligar, a aba Edifício da unidade só oferece a ligação.
    expect((await ana.get(`/api/properties/${unitId}/building`)).json().building).toEqual({ linked: false });

    const code = await linkWithCode(sindica, ana, units[0]!.id, unitId);
    // Uso único: o mesmo código não serve de novo, nem para outra unidade.
    const other = (await ana.post('/api/properties', { name: 'Outro', kind: 'apartment', features: [] })).json().property.id;
    expect((await ana.post(`/api/properties/${other}/building/link`, { code })).statusCode).toBe(400);
    // Um código errado também não.
    expect((await ana.post(`/api/properties/${other}/building/link`, { code: 'AAAAAAAAAA' })).statusCode).toBe(400);

    const list = (await sindica.get(`/api/properties/${buildingId}/units`)).json().units as BuildingUnit[];
    const linked = list.find((u) => u.id === units[0]!.id)!;
    expect(linked).toMatchObject({ label: 'Apto 11', linked: true, codeActive: false });
    // Da unidade, a gestão vê só rótulo, bloco, andar e a situação da ligação.
    expect(Object.keys(linked).sort()).toEqual(['block', 'codeActive', 'codeExpiresAt', 'floor', 'id', 'label', 'linked', 'linkedAt']);
    expect(JSON.stringify(list)).not.toContain(unitId);
    expect(JSON.stringify(list)).not.toContain('Meu apê');
    // E nada do imóvel da unidade responde para a gestão.
    for (const path of ['', '/tasks', '/documents', '/finance', '/members']) {
      expect((await sindica.get(`/api/properties/${unitId}${path}`)).statusCode, path).toBe(404);
    }
  });

  it('o painel mostra só o que a gestão liberou; as rotas do edifício seguem fechadas ao morador', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    const p = `/api/properties/${buildingId}`;
    const minutes = (await sindica.post(`${p}/documents`, { type: 'minutes', title: 'Ata da assembleia', residentsVisible: true })).json()
      .document;
    const contract = (await sindica.post(`${p}/documents`, { type: 'contract', title: 'Contrato da portaria' })).json().document;
    const shared = (await sindica.upload(`${p}/attachments?documentId=${minutes.id}`, pdf, 'ata.pdf')).json().attachment.id;
    const hidden = (await sindica.upload(`${p}/attachments?documentId=${contract.id}`, pdf, 'contrato.pdf')).json().attachment.id;
    await sindica.post(`${p}/records`, { title: 'Limpeza dos reservatórios', category: 'hydraulic', performedOn: today, costCents: 90000 });
    await linkWithCode(sindica, ana, units[0]!.id, unitId);

    const panel = (await ana.get(`/api/properties/${unitId}/building`)).json().building as UnitBuildingState;
    if (!panel.linked) throw new Error('deveria estar ligada');
    expect(panel.link).toMatchObject({ unitName: 'Apto 11', buildingName: 'Edifício Jardim' });
    expect(panel.building.managerName).toBe('Sônia Síndica');
    expect(panel.plan.tasks.length).toBeGreaterThan(5);
    expect(panel.documents.map((d) => d.title)).toEqual(['Ata da assembleia']);
    expect(panel.services).toEqual([expect.objectContaining({ title: 'Limpeza dos reservatórios', performedOn: today })]);
    // Sem dinheiro nem prestadores no painel.
    expect(JSON.stringify(panel)).not.toMatch(/cost|Cents|provider/i);

    expect((await ana.get(`/api/properties/${unitId}/building/files/${shared}`)).statusCode).toBe(200);
    expect((await ana.get(`/api/properties/${unitId}/building/files/${hidden}`)).statusCode).toBe(404);
    // O mesmo arquivo pela rota do edifício: o morador não é membro.
    expect((await ana.get(`/api/attachments/${shared}`)).statusCode).toBe(404);
    for (const path of ['', '/units', '/documents', '/records', '/issues', '/finance', '/members']) {
      expect((await ana.get(`${p}${path}`)).statusCode, path).toBe(404);
    }
    // Um documento de unidade não fica "visível aos moradores".
    const own = (await ana.post(`/api/properties/${unitId}/documents`, { type: 'deed', title: 'Escritura', residentsVisible: true })).json();
    expect(own.document.residentsVisible).toBe(false);
  });

  it('o morador abre solicitação de área comum; cada um vê só as suas', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    const bruno = await account('bruno@exemplo.com', 'Bruno');
    const brunoUnit = (await bruno.post('/api/properties', { name: 'Apê do Bruno', kind: 'apartment', features: [] })).json().property.id;
    await linkWithCode(sindica, bruno, units[1]!.id, brunoUnit);

    const res = await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Lâmpada queimada na garagem' });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().issue).toMatchObject({ title: 'Lâmpada queimada na garagem', status: 'open' });

    const forBuilding = (await sindica.get(`/api/properties/${buildingId}/issues`)).json().issues as { title: string }[];
    expect(forBuilding.map((i) => i.title)).toContain('Lâmpada queimada na garagem');
    const anaPanel = (await ana.get(`/api/properties/${unitId}/building`)).json().building;
    expect(anaPanel.myIssues).toHaveLength(1);
    const brunoPanel = (await bruno.get(`/api/properties/${brunoUnit}/building`)).json().building;
    expect(brunoPanel.myIssues).toEqual([]);
  });

  it('na venda da unidade, o painel passa para quem comprou', async () => {
    const { sindica, ana, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Portão da garagem fazendo barulho' });

    t.mailer.outbox.length = 0;
    expect((await ana.post(`/api/properties/${unitId}/transfer`, { email: 'carlos@exemplo.com' })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const carlos = await account('carlos@exemplo.com', 'Carlos');
    expect((await carlos.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    const panel = (await carlos.get(`/api/properties/${unitId}/building`)).json().building;
    expect(panel).toMatchObject({ linked: true, link: { unitName: 'Apto 11' } });
    // As solicitações de quem vendeu ficam com o edifício, não com quem comprou.
    expect(panel.myIssues).toEqual([]);
    expect((await ana.get(`/api/properties/${unitId}/building`)).statusCode).toBe(404);
  });

  it('desligar pelos dois lados, e só o dono da unidade liga', async () => {
    const { sindica, ana, unitId, units } = await setup();
    const familia = await account('familia@exemplo.com', 'Família');
    await invite(ana, unitId, 'familia@exemplo.com', 'editor', familia);
    const code = (await sindica.post(`/api/building-units/${units[0]!.id}/code`)).json().code;
    // Editor da unidade vê o painel, mas não decide a ligação.
    expect((await familia.post(`/api/properties/${unitId}/building/link`, { code })).statusCode).toBe(403);
    expect((await ana.post(`/api/properties/${unitId}/building/link`, { code })).statusCode).toBe(200);
    expect((await familia.get(`/api/properties/${unitId}/building`)).json().building.linked).toBe(true);

    expect((await sindica.post(`/api/building-units/${units[0]!.id}/unlink`)).statusCode).toBe(200);
    expect((await ana.get(`/api/properties/${unitId}/building`)).json().building).toEqual({ linked: false });

    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    expect((await ana.delete(`/api/properties/${unitId}/building/link`)).statusCode).toBe(204);
    expect((await ana.get(`/api/properties/${unitId}/building`)).json().building).toEqual({ linked: false });
  });

  it('troca de síndico sem esconder o histórico', async () => {
    const { sindica, buildingId } = await setup();
    const p = `/api/properties/${buildingId}`;
    await sindica.post(`${p}/records`, { title: 'Revisão das bombas', category: 'hydraulic', performedOn: today });
    const novo = await account('novo@exemplo.com', 'Nelson Novo');
    await invite(sindica, buildingId, 'novo@exemplo.com', 'viewer', novo);
    const novoId = (await novo.get('/api/auth/me')).json().user.id;

    // Só quem tem acesso ao edifício pode assumir.
    const stranger = (await account('estranho@exemplo.com', 'Estranho').then((c) => c.get('/api/auth/me'))).json().user.id;
    expect((await sindica.post(`${p}/manager-handover`, { userId: stranger })).statusCode).toBe(404);

    expect((await sindica.post(`${p}/manager-handover`, { userId: novoId })).statusCode).toBe(200);
    const roles = ((await novo.get(`${p}/members`)).json().members as { email: string; role: string }[]).map((m) => [m.email, m.role]);
    expect(roles.sort()).toEqual([
      ['novo@exemplo.com', 'owner'],
      ['sindica@exemplo.com', 'editor'],
    ]);
    // O novo síndico vê o histórico inteiro, inclusive o que foi feito antes dele.
    const records = (await novo.get(`${p}/records`)).json().records as { title: string; createdByName: string | null }[];
    expect(records.map((r) => r.title)).toContain('Revisão das bombas');
    // E a antiga síndica não gere mais as pessoas.
    expect((await sindica.post(`${p}/manager-handover`, { userId: novoId })).statusCode).toBe(403);
  });
});
