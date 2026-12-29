import { expect, test } from '@playwright/test';
import { addDays, todayIn } from '@zelo/shared';
import { createProperty, register, uniqueEmail } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n%escritura de teste\n');

test('documentos: guardar com arquivo, ver a validade e arquivar', async ({ page }) => {
  await register(page, 'Ana', uniqueEmail('documentos'));
  const propertyId = await createProperty(page);
  await page.goto(`/app/imoveis/${propertyId}`);
  await page.getByRole('link', { name: 'Documentos' }).click();
  await expect(page.getByText('A pasta do imóvel, sempre à mão')).toBeVisible();

  // A sugestão já abre o formulário com o tipo e o nome preenchidos.
  await page.getByRole('button', { name: 'Escritura' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Nome')).toHaveValue('Escritura');
  await dialog.getByLabel('Nome').fill('Escritura de compra e venda');
  await dialog.getByLabel('Emitido em (opcional)').fill('2020-03-10');
  await dialog.locator('input[type=file]').setInputFiles({ name: 'escritura.pdf', mimeType: 'application/pdf', buffer: PDF });
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Documento guardado.')).toBeVisible();

  const row = page.getByRole('button', { name: /Escritura de compra e venda/ });
  await expect(row).toContainText('emitido em 10 mar 2020');
  await expect(row.getByLabel('Arquivos:')).toBeVisible();
  await expect(row).toContainText(/2020\s*1$/);

  // Documento com vencimento próximo mostra o aviso.
  await page.getByRole('button', { name: 'Adicionar documento' }).click();
  await dialog.getByLabel('Tipo').selectOption('insurance');
  await expect(dialog.getByLabel('Nome')).toHaveValue('Apólice de seguro');
  // A mesma data de hoje que o app usa (São Paulo), e não a de UTC, que vira o dia às 21h.
  const soon = addDays(todayIn(), 10);
  await dialog.getByLabel('Vence em (opcional)').fill(soon);
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('button', { name: /Apólice de seguro/ })).toContainText(/Vence em 10 dias/);

  // O arquivo abre a partir do documento.
  await row.click();
  await expect(dialog.getByRole('link', { name: 'escritura.pdf', exact: true })).toBeVisible();
  await dialog.getByLabel('Observações').fill('Cartório do 2º ofício');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Documento atualizado.')).toBeVisible();
  await row.click();
  await dialog.getByRole('button', { name: 'Arquivar' }).click();
  await expect(page.getByText('Documento arquivado.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Escritura de compra e venda/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Arquivados (1)' }).click();
  await expect(page.getByRole('button', { name: /Escritura de compra e venda/ })).toBeVisible();

  // Nada muda em silêncio: o registro de alterações mostra cada passo, com quem e quando.
  await page.getByRole('button', { name: /Escritura de compra e venda/ }).click();
  await dialog.getByRole('button', { name: /Registro de alterações \(4\)/ }).click();
  const log = dialog.getByRole('list', { name: 'Registro de alterações' });
  await expect(log).toContainText('Arquivou');
  await expect(log).toContainText('Observações: — → Cartório do 2º ofício');
  await expect(log).toContainText('Anexou escritura.pdf');
  await expect(log).toContainText('Cadastrou o documento');
  await expect(log).toContainText('Ana');
  await page.keyboard.press('Escape');

  // O painel inicial lista o que precisa ser renovado e leva até a aba.
  await page.goto('/app');
  const renew = page.getByRole('link', { name: /Apólice de seguro/ });
  await expect(page.getByRole('heading', { name: 'Documentos para renovar' })).toBeVisible();
  await expect(renew).toContainText('Vence em 10 dias');
  await renew.click();
  await expect(page).toHaveURL(/aba=documentos/);
  await expect(page.getByRole('button', { name: 'Adicionar documento' })).toBeVisible();
});

test('garantia da construção: cadastrar pelo atalho do sistema, com a manutenção sugerida', async ({ page }) => {
  await register(page, 'Rui', uniqueEmail('garantia'));
  const propertyId = await createProperty(page);
  await page.goto(`/app/imoveis/${propertyId}?aba=documentos`);
  await page.getByRole('button', { name: 'Estrutura (solidez e segurança)' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Nova garantia da construção' })).toBeVisible();
  await dialog.getByLabel('Prazo: anos').fill('10');
  await dialog.getByLabel('Onde está escrito (opcional)').fill('Termo de garantia, item 1');
  await dialog.getByRole('button', { name: 'Cadastrar garantia' }).click();
  await expect(page.getByText('Garantia cadastrada.')).toBeVisible();
  const row = page.getByRole('button', { name: /^Estrutura \(solidez e segurança\), editar/ });
  await expect(row).toContainText('Vigente');
  await expect(row).toContainText('10 anos');
  await expect(row).toContainText('Termo de garantia, item 1');
});
