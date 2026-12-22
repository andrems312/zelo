import { expect, test } from '@playwright/test';
import { api, createProperty, PASSWORD, register, uniqueEmail } from './helpers';

test('excluir manda o imóvel para a lixeira, com senha, e dá para restaurar', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('lixeira'));
  const propertyId = await createProperty(page, 'Casa do Lago');
  const { dossier } = await api(page.request, 'POST', `/properties/${propertyId}/dossiers`, { includePhotos: false });

  await page.goto(`/app/imoveis/${propertyId}?aba=sobre`);
  await page.getByRole('button', { name: 'Excluir imóvel' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Ninguém mais tem acesso a este imóvel.')).toBeVisible();

  // Senha errada não exclui.
  await dialog.getByLabel('Sua senha').fill('senha-errada-123');
  await dialog.getByRole('button', { name: 'Mover para a lixeira' }).click();
  await expect(dialog.getByText('Senha incorreta.')).toBeVisible();

  await dialog.getByLabel('Sua senha').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Mover para a lixeira' }).click();
  await expect(page).toHaveURL(/\/app\/imoveis$/);
  await expect(page.getByText(/Imóvel movido para a lixeira/)).toBeVisible();

  const trash = page.getByRole('region', { name: 'Lixeira' });
  await expect(trash.getByText('Casa do Lago')).toBeVisible();
  await expect(trash.getByText(/Apagado de vez em/)).toBeVisible();

  // O link público do dossiê fica indisponível, sem dizer o motivo.
  const pub = await page.context().newPage();
  await pub.goto(`/verificar/${dossier.code}`);
  await expect(pub.getByRole('heading', { name: 'O conteúdo deste dossiê está indisponível' })).toBeVisible();
  await expect(pub.getByText('Casa do Lago')).toHaveCount(0);

  await trash.getByRole('button', { name: 'Restaurar' }).click();
  await expect(page.getByText('Imóvel restaurado.')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/app/imoveis/${propertyId}`));
  await expect(page.getByRole('heading', { name: 'Casa do Lago' })).toBeVisible();

  await pub.reload();
  await expect(pub.getByRole('heading', { name: 'O conteúdo deste dossiê está indisponível' })).toHaveCount(0);
});
