import { expect, test } from '@playwright/test';
import { api, createProperty, register, uniqueEmail } from './helpers';

test('ambientes: criar os sugeridos, ver o que há em cada um e registrar um serviço nele', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('ambientes'));
  const propertyId = await createProperty(page);

  await page.goto(`/app/imoveis/${propertyId}?aba=ambientes`);
  await expect(page.getByText('Organize o imóvel por ambiente')).toBeVisible();
  await page.getByLabel('Varanda').uncheck();
  await page.getByLabel('Mais banheiros além do social').selectOption('1');
  await page.getByRole('button', { name: /^Criar \d+ ambientes$/ }).click();
  await expect(page.getByRole('button', { name: /^Banheiro 2/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Varanda/ })).toHaveCount(0);

  // Um equipamento na cozinha aparece na página dela, e o serviço feito nele herda o ambiente.
  const { rooms } = await api(page.request, 'GET', `/properties/${propertyId}/rooms`);
  const kitchen = rooms.find((r: { name: string }) => r.name === 'Cozinha');
  const { equipment } = await api(page.request, 'POST', `/properties/${propertyId}/equipment`, {
    name: 'Purificador de água',
    category: 'hydraulic',
    roomId: kitchen.id,
  });
  await api(page.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Troca do refil',
    category: 'hydraulic',
    performedOn: '2025-06-10',
    equipmentId: equipment.id,
  });

  await page.reload();
  await page.getByRole('button', { name: /^Cozinha.*1 equipamento · 1 serviço/ }).click();
  await expect(page.getByText('Purificador de água', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Troca do refil/ })).toBeVisible();

  // Registrar a partir do ambiente já vem com ele escolhido.
  await page.getByRole('button', { name: 'Registrar serviço' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Ambiente (opcional)')).toHaveValue(kitchen.id);
  await dialog.getByLabel('O que foi feito').fill('Rejunte da bancada');
  await dialog.getByRole('button', { name: 'Registrar serviço' }).click();
  await expect(page.getByRole('button', { name: /Rejunte da bancada/ })).toBeVisible();
});
