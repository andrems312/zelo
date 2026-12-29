import { expect, test } from '@playwright/test';
import { createProperty, register, uniqueEmail } from './helpers';

test('no celular: importar a planilha de gastos, corrigir na revisão, confirmar e desfazer', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await register(page, 'Ana Planilha', uniqueEmail('planilha'));
  const propertyId = await createProperty(page, 'Casa da planilha');

  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await page.getByRole('link', { name: 'Importar' }).click();
  await expect(page).toHaveURL(/\/importar\?tipo=gastos/);
  await expect(page.getByRole('radio', { name: /Planilha de gastos/ })).toBeChecked();

  const csv = [
    'Data;Descrição;Valor',
    '05/01/2026;Condomínio janeiro;R$ 1.180,00',
    '10/01/2026;Conserto do portão;350,00',
    ';Sem data;10,00',
  ].join('\r\n');
  await page.getByLabel('Escolher arquivo: Planilha de gastos').setInputFiles({ name: 'gastos.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });

  // A revisão: nada entrou ainda; o conserto vai para o Histórico; a linha sem data trava a confirmação.
  await expect(page).toHaveURL(/\/app\/importacoes\//);
  const rows = page.getByRole('list', { name: 'Linhas da importação' });
  await expect(rows.getByRole('listitem').filter({ hasText: 'Condomínio janeiro' })).toBeVisible();
  const service = rows.getByRole('listitem').filter({ hasText: 'Conserto do portão' });
  await expect(service.getByRole('button', { name: 'Serviço', pressed: true })).toBeVisible();
  await expect(rows.getByText('Falta a data.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Importar 3' })).toBeDisabled();

  await page.getByRole('checkbox', { name: 'Importar “Sem data”' }).uncheck();
  await page.getByRole('button', { name: 'Importar 2' }).click();
  await expect(page.getByText('2 itens importados').first()).toBeVisible();

  // Entrou: o gasto em Gastos, o conserto no Histórico, marcado como importado.
  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await expect(page.getByRole('button', { name: /Conserto do portão.*Importado/ })).toBeVisible();
  await page.goBack();

  // Desfazer tira os dois.
  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByText('Importação desfeita.')).toBeVisible();
  await page.goto(`/app/imoveis/${propertyId}?aba=historico`);
  await expect(page.getByText('Conserto do portão')).toHaveCount(0);
});
