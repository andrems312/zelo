import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

test('gastos e primeiros passos atualizam na hora, mesmo já tendo sido abertos', async ({ page }) => {
  await register(page, 'Caio', uniqueEmail('cache'));
  const propertyId = await createProperty(page);

  // Abre as telas antes, para que fiquem em cache.
  await page.goto('/app');
  await expect(page.getByText(/1 de 7 concluídos/)).toBeVisible();
  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await expect(page.getByText(/Nenhum serviço registrado em \d{4}/)).toBeVisible();

  // Conclui com valor e volta para os gastos sem recarregar a página.
  await page.getByRole('link', { name: 'Plano' }).click();
  await page.getByRole('button', { name: /Marcar "Limpar e desinfetar a caixa d.água" como feita/ }).click();
  await page.getByLabel('Valor pago (R$)').fill('99,90');
  await page.getByRole('button', { name: 'Registrar', exact: true }).click();
  await expect(page.getByText(/Registrado!/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Gastos' }).click();
  await expect(page.getByText('R$ 99,90').first()).toBeVisible();
  // Com o primeiro serviço registrado, o cabeçalho passa a mostrar o "em dia". O passaporte
  // não sobe: o serviço foi registrado sem comprovante.
  await expect(page.getByText(/\d+% em dia/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Passaporte 0% completo', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Início', exact: true }).first().click();
  await expect(page.getByText(/2 de 7 concluídos/)).toBeVisible();
});

test('ao fechar um diálogo, o foco volta para o botão que o abriu, e cada tela tem o próprio título', async ({ page }) => {
  await register(page, 'Lia', uniqueEmail('foco'));
  const propertyId = await createProperty(page);
  await page.goto(`/app/imoveis/${propertyId}`);
  await expect(page).toHaveTitle('Casa da Serra · Zelo');

  const share = page.getByRole('button', { name: /Compartilhar/ });
  await share.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(share).toBeFocused();

  await page.goto('/app/agenda');
  await expect(page).toHaveTitle('Agenda · Zelo');
});
