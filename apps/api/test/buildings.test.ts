import { describe, expect, it } from 'vitest';
import {
  addDays,
  defaultFeatures,
  healthVerdicts,
  todayIn,
  type BuildingHealth,
  type BuildingMeeting,
  type BuildingUnit,
  type AppNotification,
  type DossierManifest,
  type HealthSnapshot,
  type Issue,
  type UnitBuildingState,
} from '@zelo/shared';
import { eq, sql } from 'drizzle-orm';
import { buildingHealthSnapshots, users } from '../src/db/schema';
import { snapshotAllBuildings } from '../src/modules/buildings/history';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';
import { pdfPlainText } from './pdf-text';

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

describe('edifícios: solicitações, inquilino, dossiê, saúde e assembleias', () => {
  it('a gestão vê de que unidade veio a solicitação; o resto do Zelo segue sem unidade', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    const made = (await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Portão da garagem travando' })).json().issue;
    await sindica.post(`/api/properties/${buildingId}/issues`, { title: 'Pintura da fachada', category: 'other' });

    const list = (await sindica.get(`/api/properties/${buildingId}/issues`)).json().issues as Issue[];
    expect(list.find((i) => i.title === 'Portão da garagem travando')).toMatchObject({ unitName: 'Apto 11', createdByName: 'Ana Moradora' });
    expect(list.find((i) => i.title === 'Pintura da fachada')!.unitName).toBeNull();
    expect((await sindica.get(`/api/issues/${made.id}`)).json().issue.unitName).toBe('Apto 11');
    // A visão geral (todas as solicitações da pessoa) também traz a unidade.
    const all = (await sindica.get('/api/issues')).json().issues as Issue[];
    expect(all.find((i) => i.id === made.id)!.unitName).toBe('Apto 11');
    // A moradora não alcança a solicitação pela rota do edifício.
    expect((await ana.get(`/api/issues/${made.id}`)).statusCode).toBe(404);
    // Desligada a unidade, a origem continua registrada.
    await sindica.post(`/api/building-units/${units[0]!.id}/unlink`);
    expect((await sindica.get(`/api/issues/${made.id}`)).json().issue.unitName).toBe('Apto 11');
  });

  it('o inquilino da unidade vê o painel e comunica problemas, sem ligar nem desligar', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    const lease = (
      await ana.post(`/api/properties/${unitId}/leases`, {
        tenantName: 'Lia Costa',
        tenantEmail: 'lia@exemplo.com',
        startsOn: today,
        firstDueOn: addDays(today, 5),
        rentCents: 250000,
      })
    ).json().lease;
    const lia = await account('lia@exemplo.com', 'Lia Costa');
    t.mailer.outbox.length = 0;
    expect((await ana.post(`/api/leases/${lease.id}/invite`, { email: 'lia@exemplo.com' })).statusCode).toBe(201);
    expect((await lia.post('/api/invites/accept', { token: tokenFromEmail(t.mailer.outbox.at(-1)!.text) })).statusCode).toBe(200);

    const panel = (await lia.get(`/api/properties/${unitId}/building`)).json().building as UnitBuildingState;
    expect(panel.linked).toBe(true);
    const res = await lia.post(`/api/properties/${unitId}/building/issues`, { title: 'Interfone sem som' });
    expect(res.statusCode, res.body).toBe(201);
    // Cada um vê as próprias: a dona não vê a da inquilina no painel, e vice-versa.
    expect((await ana.get(`/api/properties/${unitId}/building`)).json().building.myIssues).toEqual([]);
    expect((await lia.get(`/api/properties/${unitId}/building`)).json().building.myIssues).toHaveLength(1);
    // Ligar e desligar ficam com o dono da unidade.
    expect((await lia.delete(`/api/properties/${unitId}/building/link`)).statusCode).toBe(403);
    // E o inquilino não vira nada no edifício.
    expect((await lia.get(`/api/properties/${buildingId}`)).statusCode).toBe(404);
    expect((await lia.get(`/api/properties/${buildingId}/health`)).statusCode).toBe(404);
  });

  it('o dossiê da unidade leva o resumo do edifício, sem pessoas nem solicitações', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    const p = `/api/properties/${buildingId}`;
    await sindica.post(`${p}/documents`, { type: 'fire_certificate', title: 'AVCB', residentsVisible: true, expiresOn: addDays(today, 200) });
    await sindica.post(`${p}/documents`, { type: 'contract', title: 'Contrato da portaria' });
    await sindica.post(`${p}/warranties`, { system: 'structure', title: 'Estrutura', startsOn: addDays(today, -365), months: 120 });
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Infiltração no hall' });

    const manifestOf = async (body: object) => {
      const d = (await ana.post(`/api/properties/${unitId}/dossiers`, body)).json().dossier;
      return { d, manifest: (await ana.get(`/api/dossiers/${d.id}/manifest`)).json().manifest as DossierManifest };
    };
    // Sem a identificação, o edifício não é nomeado.
    const { d, manifest } = await manifestOf({});
    expect(manifest.version).toBe(7);
    // A saúde e as assembleias são do dossiê do próprio edifício: a unidade não as leva.
    expect(manifest).not.toHaveProperty('buildingHealth');
    expect(manifest).not.toHaveProperty('meetings');
    expect(manifest.building).toMatchObject({ name: null, unitName: null, warranties: [expect.objectContaining({ title: 'Estrutura' })] });
    expect(manifest.building!.documents.map((x) => x.title)).toEqual(['AVCB']);
    expect(manifest.building!.plan.total).toBeGreaterThan(5);
    const raw = JSON.stringify(manifest.building);
    for (const leak of ['Sônia', 'Infiltração', 'Contrato da portaria', 'Apto 12', buildingId]) expect(raw, leak).not.toContain(leak);

    const text = pdfPlainText((await ana.get(`/api/dossiers/${d.id}/pdf`)).rawPayload);
    expect(text).toContain('Edifício e áreas comuns');
    expect(text).not.toContain('Edifício Jardim');
    expect(text).not.toContain('Sônia');

    // Com a identificação, entram o nome do edifício e da unidade.
    expect((await manifestOf({ includeIdentity: true })).manifest.building).toMatchObject({ name: 'Edifício Jardim', unitName: 'Apto 11' });
    // O dono pode deixar o edifício fora.
    expect((await manifestOf({ includeBuilding: false })).manifest.building).toBeNull();
    // A página pública mostra a fotografia da emissão.
    const pub = (await (await t.client()).get(`/api/public/dossiers/${d.code}`)).json().dossier.details;
    expect(pub.content.building).toMatchObject({ name: null, plan: expect.objectContaining({ total: expect.any(Number) }) });
  });

  it('o painel de saúde junta as áreas e respeita o que cada papel vê', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    const p = `/api/properties/${buildingId}`;
    await sindica.post(`${p}/documents`, { type: 'fire_certificate', title: 'AVCB', expiresOn: addDays(today, -3) });
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Elevador fazendo barulho' });
    await sindica.post(`${p}/issues`, { title: 'Vazamento na bomba', category: 'hydraulic', priority: 'high' });

    const health = (await sindica.get(`${p}/health`)).json().health as BuildingHealth;
    expect(health.units).toEqual({ total: 2, linked: 1 });
    expect(health.plan.total).toBeGreaterThan(5);
    expect(health.plan.toConfirm).toBeGreaterThan(0);
    expect(health.issues).toMatchObject({ open: 2, highPriority: 1, fromResidents: 1 });
    expect(health.issues!.openList[0]).toMatchObject({ title: 'Vazamento na bomba', unitName: null });
    expect(health.issues!.openList.find((i) => i.title === 'Elevador fazendo barulho')!.unitName).toBe('Apto 11');
    expect(health.documents!.expired.map((x) => x.title)).toEqual(['AVCB']);
    expect(health.inspections).toMatchObject({ last: null, lastTechnical: null });
    const verdicts = healthVerdicts(health);
    expect(verdicts.documents!.level).toBe('urgent');
    expect(verdicts.issues!.level).toBe('urgent');
    expect(verdicts.inspections!.level).toBe('empty');

    // O profissional vê as mesmas áreas técnicas; a saúde não tem valores em nenhum papel.
    const eng = await account('eng@exemplo.com', 'Eng');
    await invite(sindica, buildingId, 'eng@exemplo.com', 'professional', eng);
    const forEng = (await eng.get(`${p}/health`)).json().health as BuildingHealth;
    expect(forEng.plan.total).toBe(health.plan.total);
    expect(forEng.issues!.open).toBe(2);
    expect(JSON.stringify(health)).not.toMatch(/cents|Cents|managerName|email/);

    // Fora do edifício e na unidade, não há saúde de edifício.
    expect((await ana.get(`${p}/health`)).statusCode).toBe(404);
    expect((await ana.get(`/api/properties/${unitId}/health`)).statusCode).toBe(404);
  });

  it('assembleias: registro das deliberações, ata do próprio edifício e o que vai aos moradores', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    const p = `/api/properties/${buildingId}`;
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    const ata = (await sindica.post(`${p}/documents`, { type: 'minutes', title: 'Ata da AGO', residentsVisible: true })).json().document;
    const ataPrivada = (await sindica.post(`${p}/documents`, { type: 'minutes', title: 'Ata do conselho' })).json().document;
    const alheio = (await ana.post(`/api/properties/${unitId}/documents`, { type: 'other', title: 'Meu documento' })).json().document;

    // A ata tem de ser do edifício; assembleia futura não se registra.
    expect((await sindica.post(`${p}/meetings`, { heldOn: today, title: 'AGO', documentId: alheio.id })).statusCode).toBe(400);
    expect((await sindica.post(`${p}/meetings`, { heldOn: addDays(today, 3), title: 'AGO' })).statusCode).toBe(400);

    const created = await sindica.post(`${p}/meetings`, {
      kind: 'ordinary',
      heldOn: today,
      title: 'Assembleia geral ordinária',
      decisions: ['Aprovada a previsão orçamentária', 'Aprovada a troca do portão'],
      documentId: ata.id,
      residentsVisible: true,
    });
    expect(created.statusCode, created.body).toBe(201);
    const meeting = created.json().meeting as BuildingMeeting;
    expect(meeting).toMatchObject({ kind: 'ordinary', document: { id: ata.id, residentsVisible: true } });
    const privada = (
      await sindica.post(`${p}/meetings`, { kind: 'extraordinary', heldOn: today, title: 'Reunião do conselho', documentId: ataPrivada.id })
    ).json().meeting as BuildingMeeting;

    // Editar só o título não apaga as deliberações nem a liberação.
    const edited = (await sindica.patch(`/api/meetings/${meeting.id}`, { title: 'AGO 2026' })).json().meeting as BuildingMeeting;
    expect(edited).toMatchObject({ title: 'AGO 2026', residentsVisible: true, decisions: meeting.decisions });

    // A moradora vê só a liberada; com a ata ligada porque a ata também foi liberada.
    const panel = (await ana.get(`/api/properties/${unitId}/building`)).json().building;
    expect(panel.meetings).toEqual([expect.objectContaining({ id: meeting.id, title: 'AGO 2026', documentId: ata.id })]);
    // Liberada a assembleia, mas não a ata: o painel mostra a assembleia sem a ata.
    await sindica.patch(`/api/meetings/${privada.id}`, { residentsVisible: true });
    const again = (await ana.get(`/api/properties/${unitId}/building`)).json().building;
    expect(again.meetings.find((m: { id: string }) => m.id === privada.id).documentId).toBeNull();
    // As rotas de assembleia são do edifício.
    expect((await ana.get(`${p}/meetings`)).statusCode).toBe(404);
    expect((await ana.patch(`/api/meetings/${meeting.id}`, { title: 'Título da moradora' })).statusCode).toBe(404);
    expect((await ana.get(`/api/properties/${unitId}/meetings`)).statusCode).toBe(404);

    // O conselho consulta, não edita.
    const conselho = await account('conselho@exemplo.com', 'Conselheiro');
    await invite(sindica, buildingId, 'conselho@exemplo.com', 'viewer', conselho);
    expect((await conselho.get(`${p}/meetings`)).json().meetings).toHaveLength(2);
    expect((await conselho.delete(`/api/meetings/${meeting.id}`)).statusCode).toBe(403);
    // Excluir a ata deixa a assembleia sem documento.
    await sindica.delete(`/api/documents/${ata.id}`);
    expect((await sindica.get(`${p}/meetings`)).json().meetings.find((m: BuildingMeeting) => m.id === meeting.id).document).toBeNull();
    expect((await sindica.delete(`/api/meetings/${meeting.id}`)).statusCode).toBe(204);
  });
});

describe('edifícios: avisos, histórico da saúde e dossiê do edifício', () => {
  const scan = async () => runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
  const notices = async (c: Client) => (await c.get('/api/notifications')).json() as { notifications: AppNotification[]; unread: number };

  it('a gestão recebe o aviso com a unidade de origem, na central e no e-mail', async () => {
    const { sindica, ana, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Lâmpada queimada na escada' });
    const [n] = (await notices(sindica)).notifications;
    expect(n).toMatchObject({ kind: 'issue_update', title: 'Lâmpada queimada na escada', data: { action: 'created', unitName: 'Apto 11' } });

    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    t.mailer.outbox.length = 0;
    await scan();
    const mail = t.mailer.outbox.find((m) => m.to === 'sindica@exemplo.com');
    expect(mail?.subject).toBe('1 solicitação nova de morador');
    expect(mail!.text).toContain('Lâmpada queimada na escada · Unidade Apto 11 · Ana Moradora');
    // Uma vez só: o segundo resumo do dia não repete.
    t.mailer.outbox.length = 0;
    await scan();
    expect(t.mailer.outbox.find((m) => m.to === 'sindica@exemplo.com')).toBeUndefined();
    // A moradora (que abriu) não recebe nada sobre a própria solicitação.
    expect((await notices(ana)).notifications).toEqual([]);
  });

  it('o morador que abriu acompanha a solicitação pelos avisos, sem os comentários da gestão', async () => {
    const { sindica, ana, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    const issue = (await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Portão travando' })).json().issue;
    const mine = async () => (await notices(ana)).notifications.filter((n) => n.kind === 'building_request_update');

    await sindica.post(`/api/issues/${issue.id}/notes`, { text: 'Conversar com o zelador sobre a Ana' });
    expect(await mine()).toEqual([]);
    expect((await sindica.patch(`/api/issues/${issue.id}`, { status: 'in_progress' })).statusCode).toBe(200);
    await sindica.post(`/api/issues/${issue.id}/complete`);
    const list = await mine();
    expect(list).toHaveLength(2);
    expect(list.every((n) => n.propertyId === unitId && n.issueId === issue.id && n.category === 'building')).toBe(true);
    expect(list.map((n) => n.data!.action).sort()).toEqual(['completed', 'status_changed']);
    const raw = JSON.stringify(list);
    for (const leak of ['zelador', 'Sônia']) expect(raw, leak).not.toContain(leak);
    // Com as novidades do edifício desligadas, o próximo não chega.
    await ana.patch('/api/account/preferences', { buildingNotices: false });
    await sindica.post(`/api/issues/${issue.id}/reopen`);
    expect(await mine()).toHaveLength(2);
    // Desligada a unidade, os avisos do edifício somem da central dela.
    await ana.delete(`/api/properties/${unitId}/building/link`);
    expect(await mine()).toEqual([]);
  });

  it('documento ou assembleia liberados avisam os moradores uma vez, respeitando quem pode ver', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    const p = `/api/properties/${buildingId}`;
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    // A unidade 2 é de outra pessoa, que desligou os avisos do edifício.
    const beto = await account('beto@exemplo.com', 'Beto');
    const betoUnit = (await beto.post('/api/properties', { name: 'Apê do Beto', kind: 'apartment', features: defaultFeatures('apartment') })).json()
      .property.id as string;
    await linkWithCode(sindica, beto, units[1]!.id, betoUnit);
    expect((await beto.patch('/api/account/preferences', { buildingNotices: false })).json().user.buildingNotices).toBe(false);
    // O profissional da unidade não vê o painel do edifício, então não é avisado.
    const pro = await account('pro@exemplo.com', 'Paulo Profissional');
    await invite(ana, unitId, 'pro@exemplo.com', 'professional', pro);

    const privado = (await sindica.post(`${p}/documents`, { type: 'contract', title: 'Contrato da portaria' })).json().document;
    expect((await notices(ana)).notifications).toEqual([]);
    const avcb = (await sindica.post(`${p}/documents`, { type: 'fire_certificate', title: 'AVCB', residentsVisible: true })).json().document;
    let mine = (await notices(ana)).notifications;
    expect(mine).toEqual([
      expect.objectContaining({ kind: 'building_document_shared', category: 'building', documentId: avcb.id, propertyId: unitId, title: 'AVCB' }),
    ]);
    expect(mine[0]!.data).toMatchObject({ buildingName: 'Edifício Jardim' });
    expect((await notices(beto)).notifications).toEqual([]);
    expect((await notices(pro)).notifications).toEqual([]);
    // Quem liberou não se avisa.
    expect((await notices(sindica)).notifications.filter((n) => n.kind.startsWith('building_'))).toEqual([]);

    // Esconder e liberar de novo não repete o aviso; enquanto escondido, ele some da central.
    await sindica.patch(`/api/documents/${avcb.id}`, { residentsVisible: false });
    expect((await notices(ana)).notifications).toEqual([]);
    await sindica.patch(`/api/documents/${avcb.id}`, { residentsVisible: true });
    mine = (await notices(ana)).notifications;
    expect(mine).toHaveLength(1);
    // Ele volta como lido: o recolhimento já o tinha tirado da frente.
    expect(mine[0]!.readAt).not.toBeNull();
    // Liberar um documento antes privado avisa normalmente.
    await sindica.patch(`/api/documents/${privado.id}`, { residentsVisible: true });
    expect((await notices(ana)).notifications.map((n) => n.title).sort()).toEqual(['AVCB', 'Contrato da portaria']);

    // Assembleia: na criação já liberada, e outra liberada depois.
    const ago = (
      await sindica.post(`${p}/meetings`, { heldOn: today, title: 'AGO', decisions: ['Aprovadas as contas'], residentsVisible: true })
    ).json().meeting;
    const age = (await sindica.post(`${p}/meetings`, { heldOn: today, title: 'AGE da fachada' })).json().meeting;
    await sindica.patch(`/api/meetings/${age.id}`, { residentsVisible: true });
    await sindica.patch(`/api/meetings/${age.id}`, { title: 'AGE da fachada (revisada)' });
    const meetingNotices = (await notices(ana)).notifications.filter((n) => n.kind === 'building_meeting_shared');
    expect(meetingNotices.map((n) => n.meetingId).sort()).toEqual([ago.id, age.id].sort());
    expect(meetingNotices.find((n) => n.meetingId === age.id)!.title).toBe('AGE da fachada (revisada)');

    // O e-mail leva as novidades para quem quer; Beto, sem os avisos, não recebe.
    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    t.mailer.outbox.length = 0;
    await scan();
    const mail = t.mailer.outbox.find((m) => m.to === 'ana@exemplo.com');
    expect(mail?.text).toContain('Liberados pelo edifício aos moradores');
    expect(mail!.text).toContain('AGO · Edifício Jardim');
    expect(mail!.text).not.toContain('AVCB');
    expect(t.mailer.outbox.find((m) => m.to === 'beto@exemplo.com')).toBeUndefined();

    // Desligada a unidade, os avisos do edifício saem da central dela.
    await ana.delete(`/api/properties/${unitId}/building/link`);
    expect((await notices(ana)).notifications).toEqual([]);
  });

  it('o histórico guarda um retrato por semana, imutável, e cada papel vê o que já veria', async () => {
    const { sindica, buildingId } = await setup();
    const p = `/api/properties/${buildingId}`;
    await sindica.post(`${p}/issues`, { title: 'Bomba d’água com ruído', category: 'hydraulic', priority: 'high' });
    const first = (await sindica.get(`${p}/health/history`)).json().snapshots as HealthSnapshot[];
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ rulesVersion: 1, levels: { issues: 'urgent' }, metrics: { issuesOpen: 1, issuesHighPriority: 1, unitsTotal: 2 } });
    // Um retrato só por semana: o job e uma nova consulta não criam outro nem mexem no primeiro.
    await sindica.post(`${p}/issues`, { title: 'Portão', category: 'other' });
    expect(await snapshotAllBuildings(t.db)).toMatchObject({ taken: 0 });
    const again = (await sindica.get(`${p}/health/history`)).json().snapshots as HealthSnapshot[];
    expect(again).toEqual(first);
    // O retrato não guarda títulos.
    const [row] = await t.db.select().from(buildingHealthSnapshots).where(eq(buildingHealthSnapshots.propertyId, buildingId));
    expect(JSON.stringify(row)).not.toContain('Bomba');
    // Uma semana anterior (como o job teria deixado) aparece em ordem, da mais recente à mais antiga.
    await t.db.insert(buildingHealthSnapshots).values({
      propertyId: buildingId,
      periodStart: addDays(first[0]!.periodStart, -7),
      rulesVersion: 1,
      levels: { plan: 'ok', issues: 'ok' },
      metrics: { ...first[0]!.metrics, issuesOpen: 0, issuesHighPriority: 0 },
    });
    expect(
      ((await sindica.get(`${p}/health/history`)).json().snapshots as HealthSnapshot[]).map((s) => s.periodStart),
    ).toEqual([first[0]!.periodStart, addDays(first[0]!.periodStart, -7)]);
    // A chave única impede um segundo retrato da mesma semana, mesmo por fora da API.
    await expect(
      t.db.execute(
        sql`insert into building_health_snapshots (property_id, period_start, rules_version, levels, metrics) values (${buildingId}, ${first[0]!.periodStart}, 1, '{}', '{}')`,
      ),
    ).rejects.toThrow();

    // Quem não vê solicitações também não as vê no histórico.
    const tecnico = await account('tecnico@exemplo.com', 'Técnico');
    await invite(sindica, buildingId, 'tecnico@exemplo.com', 'professional', tecnico);
    const forPro = (await tecnico.get(`${p}/health/history`)).json().snapshots as HealthSnapshot[];
    const canIssues = forPro[0]!.metrics.issuesOpen !== null;
    if (!canIssues) expect(forPro[0]!.levels).not.toHaveProperty('issues');
    // Morador e estranho não alcançam a rota.
    const ana = await account('outra@exemplo.com', 'Outra');
    expect((await ana.get(`${p}/health/history`)).statusCode).toBe(404);
  });

  it('o dossiê do edifício leva a saúde e, se a gestão marcar, as assembleias liberadas', async () => {
    const { sindica, buildingId } = await setup();
    const p = `/api/properties/${buildingId}`;
    const ata = (await sindica.post(`${p}/documents`, { type: 'minutes', title: 'Ata da AGO', residentsVisible: true })).json().document;
    await sindica.post(`${p}/issues`, { title: 'Infiltração no apto do Sr. Lima', category: 'hydraulic' });
    const ago = (
      await sindica.post(`${p}/meetings`, {
        heldOn: today,
        title: 'AGO 2026',
        decisions: ['Aprovadas as contas de 2025'],
        documentId: ata.id,
        residentsVisible: true,
      })
    ).json().meeting;
    await sindica.post(`${p}/meetings`, { heldOn: today, title: 'Reunião reservada do conselho', decisions: ['Assunto interno'] });

    const issue = async (body: object) => {
      const res = await sindica.post(`${p}/dossiers`, body);
      expect(res.statusCode, res.body).toBe(201);
      const d = res.json().dossier;
      return { d, manifest: (await sindica.get(`/api/dossiers/${d.id}/manifest`)).json().manifest as DossierManifest };
    };
    // Padrão: a saúde entra; as assembleias, não.
    const { manifest: basic } = await issue({});
    expect(basic.buildingHealth).toMatchObject({ asOf: today, rulesVersion: 1, metrics: { issuesOpen: 1 } });
    expect(basic.buildingHealth!.areas.map((a) => a.area)).toContain('plan');
    expect(basic.meetings).toBeNull();
    expect(basic.building).toBeNull();
    expect(JSON.stringify(basic.buildingHealth)).not.toContain('Lima');

    const { d, manifest } = await issue({ includeMeetings: true, includeBuildingHealth: false });
    expect(manifest.buildingHealth).toBeNull();
    expect(manifest.meetings).toEqual([expect.objectContaining({ id: ago.id, title: 'AGO 2026', documentId: ata.id })]);
    expect(JSON.stringify(manifest)).not.toContain('Reunião reservada');

    const text = pdfPlainText((await sindica.get(`/api/dossiers/${d.id}/pdf`)).rawPayload);
    expect(text).toContain('Assembleias');
    expect(text).toContain('Aprovadas as contas de 2025');
    const { d: withHealth } = await issue({});
    expect(pdfPlainText((await sindica.get(`/api/dossiers/${withHealth.id}/pdf`)).rawPayload)).toContain('Saúde do edifício na emissão');

    // A página pública mostra a fotografia e o que mudou depois.
    const pub = async (code: string) => (await (await t.client()).get(`/api/public/dossiers/${code}`)).json().dossier.details.content;
    expect((await pub(d.code)).meetings).toEqual([expect.objectContaining({ title: 'AGO 2026', change: 'unchanged' })]);
    await sindica.patch(`/api/meetings/${ago.id}`, { residentsVisible: false });
    expect((await pub(d.code)).meetings[0].change).toBe('removed');
  });

  it('dossiês antigos (sem saúde nem assembleias) continuam abrindo', async () => {
    const { sindica, buildingId } = await setup();
    const d = (await sindica.post(`/api/properties/${buildingId}/dossiers`, {})).json().dossier;
    // Simula um manifesto da versão 6: sem as chaves novas.
    await t.db.execute(sql`update dossiers set manifest = (manifest - 'buildingHealth' - 'meetings') || '{"version": 6}' where id = ${d.id}`);
    const res = await (await t.client()).get(`/api/public/dossiers/${d.code}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().dossier.details.content).toMatchObject({ buildingHealth: null, meetings: null });
  });
});

describe('edifícios: experiência do síndico e do inquilino', () => {
  it('quem começa por um edifício tem primeiros passos de edifício; quem só aluga não vê os de dono', async () => {
    const { sindica, ana, buildingId, unitId, units } = await setup();
    let s = (await sindica.get('/api/onboarding')).json().onboarding;
    expect(s).toMatchObject({ track: 'building', propertyId: buildingId, done: { property: true, units: true, link: false, residentDocs: false, warranty: false } });
    await sindica.post(`/api/properties/${buildingId}/documents`, { type: 'condominium', title: 'Regulamento', residentsVisible: true });
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    s = (await sindica.get('/api/onboarding')).json().onboarding;
    expect(s.done).toMatchObject({ link: true, residentDocs: true });
    // A moradora começou pela própria unidade: trilha de casa.
    expect((await ana.get('/api/onboarding')).json().onboarding.track).toBe('home');

    const lease = (
      await ana.post(`/api/properties/${unitId}/leases`, {
        tenantName: 'Lia Costa',
        tenantEmail: 'lia@exemplo.com',
        startsOn: today,
        firstDueOn: addDays(today, 5),
        rentCents: 250000,
      })
    ).json().lease;
    const lia = await account('lia@exemplo.com', 'Lia Costa');
    t.mailer.outbox.length = 0;
    await ana.post(`/api/leases/${lease.id}/invite`, { email: 'lia@exemplo.com' });
    await lia.post('/api/invites/accept', { token: tokenFromEmail(t.mailer.outbox.at(-1)!.text) });
    expect((await lia.get('/api/onboarding')).json().onboarding).toMatchObject({ track: 'tenant', propertyId: null });
  });

  it('a tela inicial do síndico mostra de que unidade veio a solicitação', async () => {
    const { sindica, ana, unitId, units } = await setup();
    await linkWithCode(sindica, ana, units[0]!.id, unitId);
    await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Interfone mudo' });
    const overview = (await sindica.get('/api/overview')).json();
    expect(overview.issues).toEqual([expect.objectContaining({ title: 'Interfone mudo', unitName: 'Apto 11' })]);
  });
});
