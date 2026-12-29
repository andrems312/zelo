import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

test('reforma no celular: planeja, paga, conclui e vira serviço no Histórico sem contar duas vezes nos gastos', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, 'Lia', uniqueEmail('reforma'));
  const propertyId = await createProperty(page);

  await page.goto(`/app/imoveis/${propertyId}?aba=reformas`);
  await page.getByRole('button', { name: 'Nova reforma' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome da reforma').fill('Pintura do apartamento');
  await dialog.getByLabel('Orçamento (R$, opcional)').fill('5.000,00');
  await dialog.getByLabel('Número da ART/RRT (opcional)').fill('RRT 555');
  await dialog.getByRole('button', { name: 'Criar reforma' }).click();
  await expect(page.getByText('Reforma criada.')).toBeVisible();

  await page.getByRole('link', { name: /Pintura do apartamento/ }).click();
  await page.getByRole('button', { name: 'A obra começou' }).click();
  await expect(page.getByText('Obra começou.')).toBeVisible();

  await page.getByRole('button', { name: 'Pagamento' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Descrição').fill('Mão de obra');
  await dialog.getByLabel('Valor (R$)').fill('4.200,00');
  await dialog.getByRole('button', { name: 'Lançar' }).click();
  await expect(page.getByText('Pagamento lançado: já está em Gastos.')).toBeVisible();
  await expect(page.getByText(/R\$\s4\.200,00 pago/)).toBeVisible();

  await page.getByRole('button', { name: 'Concluir reforma' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Concluir e registrar' }).click();
  await expect(page.getByText('Reforma concluída: o serviço entrou no Histórico e será selado.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver o serviço' })).toBeVisible();

  // No Histórico, como serviço de reforma; nos gastos, uma vez só.
  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await expect(page.getByText('Pintura do apartamento').first()).toBeVisible();
  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await expect(page.getByText(/1 lançamento · R\$\s4\.200,00 pagos/)).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
