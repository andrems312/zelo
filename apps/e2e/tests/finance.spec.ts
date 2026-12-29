import { expect, test } from '@playwright/test';
import { addDays, todayIn } from '@zelo/shared';
import { createProperty, register, uniqueEmail } from './helpers';

test('financeiro no celular: conta recorrente vira conta a pagar, é paga e entra nos lançamentos', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, 'Bia', uniqueEmail('financeiro'));
  const propertyId = await createProperty(page);

  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await expect(page.getByText('Todos os custos do imóvel num lugar só')).toBeVisible();
  await page.getByRole('button', { name: 'Cadastrar conta recorrente' }).click();
  const dialog = page.getByRole('dialog');
  // Anual: uma só conta entra nos próximos 45 dias, seja qual for a data de hoje.
  await dialog.getByLabel('Descrição').fill('Seguro residencial');
  await dialog.getByLabel('Categoria').selectOption('insurance');
  await dialog.getByLabel('Valor de cada vez (R$)').fill('680,00');
  await dialog.getByLabel('Frequência').selectOption('12');
  await dialog.getByLabel('Próximo vencimento').fill(addDays(todayIn(), 5));
  await dialog.getByRole('button', { name: 'Cadastrar' }).click();

  // A próxima conta aparece para pagar; a recorrência, com o custo do ano.
  await expect(page.getByRole('heading', { name: 'Contas a pagar' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Seguro residencial Vence/ })).toBeVisible();
  await expect(page.getByText('R$ 680,00 por ano, somadas.')).toBeVisible();
  await expect(page.getByText('Previsão dos próximos 12 meses')).toBeVisible();

  await page.getByRole('button', { name: 'Pagar' }).first().click();
  await page.getByRole('dialog').getByLabel('Valor pago (R$)').fill('701,30');
  await page.getByRole('button', { name: 'Marcar como paga' }).click();
  await expect(page.getByText('“Seguro residencial” marcada como paga.')).toBeVisible();

  // Já pago, entra nos lançamentos do ano em que foi pago (hoje).
  await expect(page.getByRole('heading', { name: 'Contas a pagar' })).toHaveCount(0);
  await expect(page.getByText(/1 lançamento · R\$\s701,30 pagos/)).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('comprovante da despesa: enviar pela despesa, ver o clipe na lista e abrir o arquivo', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, 'Rui', uniqueEmail('comprovante'));
  const propertyId = await createProperty(page);

  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await page.getByRole('button', { name: 'Lançar uma despesa' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Descrição').fill('IPTU 2026');
  await dialog.getByLabel('Categoria').selectOption('tax');
  await dialog.getByLabel('Valor (R$)').fill('1.420,00');
  await dialog.getByRole('button', { name: 'Lançar despesa' }).click();
  await expect(page.getByText('Despesa lançada.')).toBeVisible();

  // O comprovante entra ao editar a despesa, e a lista da janela atualiza na hora.
  const row = page.getByRole('button', { name: /^IPTU 2026/ });
  await row.click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Comprovantes' })).toBeVisible();
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'guia-iptu.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%guia paga\n') });
  await expect(page.getByText('Arquivos adicionados.')).toBeVisible();
  const link = dialog.getByRole('link', { name: 'guia-iptu.pdf', exact: true });
  await expect(link).toBeVisible();

  // O arquivo abre como PDF.
  const href = await link.getAttribute('href');
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');

  await page.keyboard.press('Escape');
  await expect(row.getByLabel('Com comprovante')).toBeVisible();
});
