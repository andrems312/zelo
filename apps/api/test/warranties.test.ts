import { describe, expect, it } from 'vitest';
import { addDays, addMonths, defaultFeatures, todayIn, type AppNotification, type ConstructionWarranty } from '@zelo/shared';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { sealPendingRecords } from '../src/modules/records/seal';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';
import { pdfPlainText } from './pdf-text';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  return c;
}

async function setup() {
  const ana = await account('ana@exemplo.com', 'Ana');
  const handover = addMonths(today, -18);
  const propertyId = (
    await ana.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house'), handoverDate: handover })
  ).json().property.id as string;
  const tasks = (await ana.get(`/api/properties/${propertyId}/tasks`)).json().tasks as { id: string; templateKey: string }[];
  return { ana, propertyId, handover, task: (key: string) => tasks.find((x) => x.templateKey === key)!.id };
}

describe('garantias da construção', () => {
  it('guarda prazo e fonte, calcula o fim e mostra a prova da manutenção exigida', async () => {
    const { ana, propertyId, handover, task } = await setup();
    const p = `/api/properties/${propertyId}`;
    const doc = (await ana.post(`${p}/documents`, { type: 'owner_manual', title: 'Manual do proprietário' })).json().document;
    const grout = task('grout_sealing');
    const created = await ana.post(`${p}/warranties`, {
      system: 'waterproofing',
      title: 'Impermeabilização das áreas molhadas',
      startsOn: handover,
      months: 60,
      source: 'Termo de garantia, item 4',
      documentId: doc.id,
      conditions: 'Revisar rejuntes e silicone uma vez por ano.',
      taskIds: [grout],
    });
    expect(created.statusCode).toBe(201);
    const w = created.json().warranty as ConstructionWarranty;
    expect(w.endsOn).toBe(addMonths(handover, 60));
    expect(w.status).toBe('active');
    expect(w.documentTitle).toBe('Manual do proprietário');
    expect(w.maintenance).toEqual([expect.objectContaining({ taskId: grout, doneCount: 0, lastDoneOn: null })]);

    // Registrar o serviço da tarefa vira prova dentro da garantia.
    const done = addDays(today, -10);
    await ana.post(`/api/tasks/${grout}/complete`, { doneOn: done });
    let list = (await ana.get(`${p}/warranties`)).json().warranties as ConstructionWarranty[];
    expect(list[0]!.maintenance[0]).toMatchObject({ doneCount: 1, lastDoneOn: done });
    expect(list[0]!.maintenanceOverdue).toBe(false);

    // Manutenção exigida atrasada: a garantia avisa (sem afirmar que foi perdida).
    await ana.patch(`/api/tasks/${grout}`, { nextDueDate: addDays(today, -3) });
    list = (await ana.get(`${p}/warranties`)).json().warranties;
    expect(list[0]!.maintenanceOverdue).toBe(true);

    // Editar o prazo recalcula o fim; trocar as manutenções substitui a lista.
    const edited = (await ana.patch(`/api/warranties/${w.id}`, { months: 12, taskIds: [] })).json().warranty as ConstructionWarranty;
    expect(edited.endsOn).toBe(addMonths(handover, 12));
    expect(edited.status).toBe('expired');
    expect(edited.maintenance).toEqual([]);
    expect(edited.maintenanceOverdue).toBe(false);

    expect((await ana.delete(`/api/warranties/${w.id}`)).statusCode).toBe(204);
    expect((await ana.get(`${p}/warranties`)).json().warranties).toEqual([]);
  });

  it('não aceita documento ou manutenção de outro imóvel; inquilino não vê; editor-leitor não altera', async () => {
    const { ana, propertyId } = await setup();
    const other = (await ana.post('/api/properties', { name: 'Outra', kind: 'apartment', features: [] })).json().property.id;
    const otherDoc = (await ana.post(`/api/properties/${other}/documents`, { type: 'other', title: 'Outro' })).json().document;
    const base = { system: 'structure', title: 'Estrutura', startsOn: today, months: 60 };
    const p = `/api/properties/${propertyId}`;
    expect((await ana.post(`${p}/warranties`, { ...base, documentId: otherDoc.id })).statusCode).toBe(400);
    expect((await ana.post(`${p}/warranties`, { ...base, months: 0 })).statusCode).toBe(400);
    const w = (await ana.post(`${p}/warranties`, base)).json().warranty;

    t.mailer.outbox.length = 0;
    await ana.post(`${p}/invites`, { email: 'bia@exemplo.com', role: 'viewer' });
    const biaToken = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const bia = await account('bia@exemplo.com', 'Bia');
    expect((await bia.post('/api/invites/accept', { token: biaToken })).statusCode).toBe(200);
    expect((await bia.get(`${p}/warranties`)).json().warranties).toHaveLength(1);
    expect((await bia.patch(`/api/warranties/${w.id}`, { months: 1 })).statusCode).toBe(403);

    const lease = (
      await ana.post(`${p}/leases`, { tenantName: 'Lia', tenantEmail: 'lia@exemplo.com', startsOn: today, firstDueOn: today, rentCents: 100000 })
    ).json().lease;
    const lia = await account('lia@exemplo.com', 'Lia');
    t.mailer.outbox.length = 0;
    expect((await ana.post(`/api/leases/${lease.id}/invite`, { email: 'lia@exemplo.com' })).statusCode).toBe(201);
    expect((await lia.post('/api/invites/accept', { token: tokenFromEmail(t.mailer.outbox.at(-1)!.text) })).statusCode).toBe(200);
    expect((await lia.get(`${p}/warranties`)).statusCode).toBe(403);
  });

  it('avisa 90 dias antes do fim, na tela inicial e nas notificações', async () => {
    const { ana, propertyId } = await setup();
    const endsIn = 60;
    await ana.post(`/api/properties/${propertyId}/warranties`, {
      system: 'facade',
      title: 'Revestimento da fachada',
      startsOn: addMonths(addDays(today, endsIn), -24),
      months: 24,
    });
    const overview = (await ana.get('/api/overview')).json();
    expect(overview.warranties).toEqual([expect.objectContaining({ kind: 'construction', title: 'Revestimento da fachada' })]);

    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    const page = (await ana.get('/api/notifications')).json() as { notifications: AppNotification[] };
    expect(page.notifications.find((n) => n.kind === 'warranty_expiring')).toMatchObject({ title: 'Revestimento da fachada' });
  });

  it('o dossiê leva as garantias e a prova da manutenção, congeladas na emissão', async () => {
    const { ana, propertyId, handover, task } = await setup();
    const p = `/api/properties/${propertyId}`;
    const grout = task('grout_sealing');
    await ana.post(`${p}/warranties`, {
      system: 'waterproofing',
      title: 'Impermeabilização das áreas molhadas',
      startsOn: handover,
      months: 60,
      source: 'Termo de garantia, item 4',
      taskIds: [grout],
    });
    await ana.post(`/api/tasks/${grout}/complete`, { doneOn: addDays(today, -5) });
    await sealPendingRecords(t.db, 0);
    const dossier = (await ana.post(`${p}/dossiers`, { includePhotos: false })).json().dossier;
    const manifest = (await ana.get(`/api/dossiers/${dossier.id}/manifest`)).json().manifest;
    expect(manifest.version).toBeGreaterThanOrEqual(5);
    expect(manifest.warranties).toEqual([
      expect.objectContaining({
        title: 'Impermeabilização das áreas molhadas',
        endsOn: addMonths(handover, 60),
        maintenance: [expect.objectContaining({ taskId: grout, doneCount: 1, overdue: false })],
      }),
    ]);
    const text = pdfPlainText((await ana.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload).replace(/\s+/g, ' ');
    for (const expected of ['Garantias da construção', 'Impermeabilização das áreas molhadas', 'Fonte: Termo de garantia, item 4', '5 anos · Vigente', '1 registro, último em']) {
      expect(text, expected).toContain(expected);
    }
  });
});
