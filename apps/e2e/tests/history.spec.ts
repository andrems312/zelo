import { expect, test } from '@playwright/test';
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
