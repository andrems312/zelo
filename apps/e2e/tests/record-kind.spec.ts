import { expect, test } from '@playwright/test';
import { api, createProperty, register, uniqueEmail } from './helpers';

test('serviço com tipo e equipamento; classificação ajustável depois do selo', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('tipo'));
  const propertyId = await createProperty(page);
  await api(page.request, 'POST', `/properties/${propertyId}/equipment`, { name: 'Ar-condicionado da sala', category: 'climate' });

  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await page.getByRole('button', { name: 'Registrar serviço' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('O que foi feito').fill('Troca do capacitor');
  await expect(dialog.getByLabel('Tipo de serviço')).toHaveValue('repair');
  // Escolher o equipamento traz a categoria dele.
  await dialog.getByLabel('Equipamento (opcional)').selectOption({ label: 'Ar-condicionado da sala' });
  await expect(dialog.getByLabel('Categoria')).toHaveValue('climate');
  await dialog.getByRole('button', { name: 'Registrar serviço' }).click();
  await expect(page.getByText('Serviço registrado.')).toBeVisible();

  const row = page.getByRole('button', { name: /Troca do capacitor/ });
  await expect(row).toContainText('Conserto');
  await expect(row).toContainText('Ar-condicionado da sala');

  // Selado, o registro não pode ser corrigido, mas pode ser classificado.
  const { records } = await api(page.request, 'GET', `/properties/${propertyId}/records`);
  await api(page.request, 'POST', `/records/${records[0].id}/seal`);
  await page.reload();
  await row.click();
  await expect(dialog.getByRole('button', { name: 'Corrigir' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Classificar' }).click();
  await dialog.getByLabel('Tipo de serviço').selectOption('replacement');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Classificação salva.')).toBeVisible();
  await expect(dialog).toContainText('Troca · Climatização e aquecimento');
  await page.keyboard.press('Escape');
  await expect(row).toContainText('Troca');

  // O selo continua válido.
  await page.getByRole('button', { name: 'Verificar integridade' }).click();
  await expect(page.getByText('Tudo confere')).toBeVisible();
});
