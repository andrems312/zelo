import { expect, test } from '@playwright/test';
import { api, createProperty, register, uniqueEmail } from './helpers';

test('equipamento: história dos serviços, registro de alterações e tirar de uso', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('equipamento'));
  const propertyId = await createProperty(page);
  const { equipment: old } = await api(page.request, 'POST', `/properties/${propertyId}/equipment`, {
    name: 'Aquecedor antigo',
    category: 'gas',
    installedOn: '2018-05-10',
  });
  await api(page.request, 'POST', `/properties/${propertyId}/equipment`, { name: 'Aquecedor novo', category: 'gas' });
  await api(page.request, 'POST', `/properties/${propertyId}/records`, {
    title: 'Revisão do aquecedor',
    kind: 'maintenance',
    category: 'gas',
    performedOn: '2025-04-02',
    costCents: 25000,
    equipmentId: old.id,
  });

  await page.goto(`/app/imoveis/${propertyId}?aba=equipamentos`);
  await page.getByRole('button', { name: /Aquecedor antigo/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('1 serviço · R$ 250,00 · último em 2 abr 2025')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Revisão do aquecedor/ })).toContainText('Manutenção');

  // Editar fica no registro de alterações, com o antes e o depois.
  await dialog.getByRole('button', { name: 'Editar' }).click();
  await dialog.getByLabel('Modelo').fill('REU-E200');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Equipamento atualizado.')).toBeVisible();
  await dialog.getByRole('button', { name: /Registro de alterações/ }).click();
  await expect(dialog.getByText('Modelo: — → REU-E200')).toBeVisible();
  await expect(dialog.getByText('Cadastrou o equipamento')).toBeVisible();

  // Tirar de uso, substituído pelo novo.
  await dialog.getByRole('button', { name: 'Tirar de uso' }).click();
  await dialog.getByLabel('Substituído por (opcional)').selectOption({ label: 'Aquecedor novo' });
  await dialog.getByRole('button', { name: 'Tirar de uso' }).click();
  await expect(page.getByText('Equipamento fora de uso. A história dele continua aqui.')).toBeVisible();
  await expect(dialog.getByText(/^Fora de uso desde/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Voltar a usar' })).toBeVisible();

  // O substituto aponta para o antigo.
  await dialog.getByRole('button', { name: 'Aquecedor novo' }).click();
  await expect(dialog.getByText('Substituiu')).toBeVisible();
  await page.keyboard.press('Escape');

  await expect(page.getByText('1 equipamento em uso')).toBeVisible();
  await page.getByRole('button', { name: 'Fora de uso (1)' }).click();
  await expect(page.getByRole('button', { name: /Aquecedor antigo/ })).toContainText('trocado por Aquecedor novo');
});
