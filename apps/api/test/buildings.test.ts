import { describe, expect, it } from 'vitest';
import {
  addDays,
  defaultFeatures,
  healthVerdicts,
  todayIn,
  type BuildingHealth,
  type BuildingMeeting,
  type BuildingUnit,
  type DossierManifest,
  type Issue,
  type UnitBuildingState,
} from '@zelo/shared';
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
    expect(manifest.version).toBe(6);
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
