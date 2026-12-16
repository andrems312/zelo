import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

test('identificação do imóvel: endereço, registro e características', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('identidade'));
  const propertyId = await createProperty(page);
  await page.goto(`/app/imoveis/${propertyId}?aba=sobre`);

  await page.getByLabel('Rua ou avenida').fill('Rua das Hortênsias');
  await page.getByLabel('Número').fill('45');
  await page.getByLabel('Bairro').fill('Capivari');
  await page.getByLabel('CEP').fill('12460000');
  await page.getByLabel('Matrícula').fill('78.910');
  await page.getByLabel('Área construída (m²)').fill('180,456');
  await page.getByLabel('Quartos').fill('3');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Use no máximo duas casas decimais.')).toBeVisible();

  await page.getByLabel('Área construída (m²)').fill('180,5');
  await page.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByText('Imóvel atualizado.')).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('CEP')).toHaveValue('12460-000');
  await expect(page.getByLabel('Área construída (m²)')).toHaveValue('180,5');
  await expect(page.getByLabel('Quartos')).toHaveValue('3');
  await expect(page.getByText('Rua das Hortênsias, 45 · Capivari')).toBeVisible();
});
