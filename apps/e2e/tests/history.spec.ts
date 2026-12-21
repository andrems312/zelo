import { expect, test } from '@playwright/test';
import { todayIn } from '@zelo/shared';
import { api, createProperty, register, uniqueEmail } from './helpers';

test('concluir manutenção com valor: entra no histórico, é selada e aparece nos gastos', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('historico'));
  const propertyId = await createProperty(page);
  await page.goto(`/app/imoveis/${propertyId}`);

  await page.getByRole('button', { name: /Marcar "Limpar e desinfetar a caixa d.água" como feita/ }).click();
  await page.getByLabel('Valor pago (R$)').fill('180,50');
  await page.getByRole('button', { name: 'Registrar', exact: true }).click();
  await expect(page.getByText(/Registrado!/)).toBeVisible();

  await page.getByRole('link', { name: 'Histórico' }).click();
  const row = page.getByText('Limpar e desinfetar a caixa d’água').first();
  await expect(row).toBeVisible();

  // Selar e conferir a integridade.
  const { records } = await api(page.request, 'GET', `/properties/${propertyId}/records`);
  await api(page.request, 'POST', `/records/${records[0].id}/seal`);
  await page.reload();
  await page.getByRole('button', { name: /Verificar integridade/ }).click();
  await expect(page.getByText(/Tudo confere/)).toBeVisible();

  await page.getByRole('link', { name: 'Gastos' }).click();
  await expect(page.getByText('R$ 180,50').first()).toBeVisible();
  await page.getByRole('button', { name: 'Ver tabela' }).click();
  await expect(page.getByRole('table')).toContainText('R$ 180,50');
});

test('nota esquecida entra depois do selo como comprovante complementar, sem quebrar a integridade', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('complementar'));
  const propertyId = await createProperty(page);
  const { record } = await api(page.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Troca do disjuntor',
    category: 'electrical',
    performedOn: todayIn(),
  });
  await api(page.request, 'POST', `/records/${record.id}/seal`);

  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await page.getByRole('button', { name: /Troca do disjuntor/ }).click();
  const dialog = page.getByRole('dialog');
  const extra = dialog.getByRole('region', { name: 'Comprovantes adicionados depois do selo' });
  await expect(extra).toContainText('fora do selo');
  await extra
    .locator('input[type=file]')
    .setInputFiles({ name: 'nota-disjuntor.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%nota\n') });
  await expect(page.getByText('Arquivos adicionados.')).toBeVisible();
  await expect(extra.getByRole('link', { name: 'nota-disjuntor.pdf', exact: true })).toBeVisible();
  await expect(extra).toContainText(/em \d{2}\/\d{2}\/\d{4}/);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /Verificar integridade/ }).click();
  await expect(page.getByText(/Tudo confere/)).toBeVisible();
});
