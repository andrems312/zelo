import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

test('seguro no celular: apólice, ocorrência vira sinistro e a indenização entra nos gastos', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, 'Rui', uniqueEmail('seguro'));
  const propertyId = await createProperty(page);

  // A apólice, com a assistência à mão.
  await page.goto(`/app/imoveis/${propertyId}?aba=seguros`);
  await page.getByRole('button', { name: 'Cadastrar apólice' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Seguradora').fill('Seguradora Teste');
  await dialog.getByLabel('Assistência 24h (opcional)').fill('0800 123 4567');
  await dialog.getByRole('button', { name: '+ Danos elétricos' }).click();
  await dialog.getByRole('button', { name: 'Cadastrar apólice' }).click();
  await expect(page.getByText('Apólice cadastrada.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Assistência 24h: 0800 123 4567' })).toBeVisible();
  await expect(page.getByText('Danos elétricos')).toBeVisible();

  // A ocorrência, com a causa e os danos.
  await page.goto(`/app/imoveis/${propertyId}?aba=solicitacoes`);
  await page.getByRole('button', { name: 'Registrar ocorrência' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('O que aconteceu').fill('Curto no quadro queimou o chuveiro');
  await dialog.getByLabel('Causa').selectOption('electrical');
  await dialog.getByLabel('Danos').fill('Chuveiro e disjuntor queimados.');
  await dialog.getByRole('button', { name: 'Registrar ocorrência' }).click();
  await expect(page.getByRole('heading', { name: 'Curto no quadro queimou o chuveiro' })).toBeVisible();
  await expect(page.getByText('Chuveiro e disjuntor queimados.')).toBeVisible();

  // Vira sinistro, já com a apólice escolhida (é a única).
  await page.getByRole('button', { name: 'Abrir sinistro' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Número do sinistro (opcional)').fill('SIN-1');
  await dialog.getByRole('button', { name: 'Registrar sinistro' }).click();
  await expect(page.getByText('Sinistro na Seguradora Teste')).toBeVisible();

  // A seguradora paga: o dinheiro entra nos gastos como recebimento.
  await page.getByRole('link', { name: 'Acompanhar em Seguros' }).click();
  await page.getByRole('button', { name: /Curto no quadro queimou o chuveiro/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Atualizar andamento' }).click();
  await dialog.getByLabel('Situação').selectOption('paid');
  await dialog.getByLabel('Valor recebido (R$)').fill('1.500,00');
  await dialog.getByRole('button', { name: 'Salvar andamento' }).click();
  await expect(page.getByText('Indenização registrada: ela entrou em Gastos como recebimento.')).toBeVisible();
  await expect(dialog.getByText(/Indenização paga: R\$\s1\.500,00/)).toBeVisible();

  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await expect(page.getByText('+ R$ 1.500,00')).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
