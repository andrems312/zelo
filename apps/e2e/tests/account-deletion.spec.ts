import { expect, test } from '@playwright/test';
import { api, createProperty, PASSWORD, register, uniqueEmail } from './helpers';

test('excluir a conta: pede para transferir ou excluir os imóveis antes, depois apaga', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('conta'));
  const propertyId = await createProperty(page, 'Casa do Morro');

  await page.goto('/app/configuracoes');
  await page.getByRole('button', { name: 'Excluir conta' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Você ainda é proprietário de um imóvel')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Casa do Morro' })).toBeVisible();
  await expect(dialog.getByLabel('Sua senha')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Entendi' }).click();

  await api(page.request, 'POST', `/properties/${propertyId}/trash`, { password: PASSWORD });
  await page.reload();
  await page.getByRole('button', { name: 'Excluir conta' }).click();
  await expect(dialog.getByText('O imóvel na lixeira (Casa do Morro) é apagado de vez agora.')).toBeVisible();
  await dialog.getByLabel('Sua senha').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Excluir definitivamente' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/app');
  await expect(page).toHaveURL(/\/entrar/);
});
