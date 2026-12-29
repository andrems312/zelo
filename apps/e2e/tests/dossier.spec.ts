import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { api, createProperty, register, uniqueEmail } from './helpers';

test('dossiê: gera o PDF e qualquer pessoa confere a autenticidade pelo código', async ({ page, browser }) => {
  await register(page, 'Ana', uniqueEmail('dossie'));
  const propertyId = await createProperty(page, 'Casa do Dossiê');
  for (const title of ['Troca do chuveiro', 'Revisão do telhado']) {
    const { record } = await api(page.request, 'POST', `/properties/${propertyId}/records`, {
      title,
      category: 'other',
      performedOn: '2026-01-15',
    });
    await api(page.request, 'POST', `/records/${record.id}/seal`);
  }

  await page.goto(`/app/imoveis/${propertyId}`);
  await page.getByRole('button', { name: 'Dossiê PDF' }).click();
  await expect(page.getByText('2 serviços selados entram no dossiê.')).toBeVisible();
  // Padrões fortes: sem valores, endereço nem arquivos; o resto fica em "Mais opções".
  await expect(page.getByText(/Valores, endereço e matrícula, os arquivos na página de verificação/)).toBeVisible();
  await page.getByText('Mais opções').click();
  await expect(page.getByLabel(/Incluir endereço, matrícula e áreas/)).not.toBeChecked();
  await page.getByLabel(/Incluir endereço, matrícula e áreas/).check();
  await expect(page.getByLabel('Prazo do código e do link')).toHaveValue('90');
  await page.getByLabel('Prazo do código e do link').selectOption('30');
  await page.getByRole('button', { name: 'Gerar dossiê' }).click();
  await expect(page.getByText('Dossiê pronto')).toBeVisible();
  const code = (await page.getByRole('dialog').locator('.font-mono').first().textContent())!.trim();

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Baixar PDF' }).click()]);
  const pdfPath = (await download.path())!;
  expect(readFileSync(pdfPath).subarray(0, 5).toString()).toBe('%PDF-');

  // A lista guarda a fotografia da emissão, com a impressão digital.
  await page.getByRole('button', { name: 'Voltar' }).click();
  await expect(page.getByText(/· com endereço/)).toBeVisible();
  await expect(page.getByText(/Fotografia: 0 documentos · 0 equipamentos · 0 arquivos/)).toBeVisible();

  // Página pública, sem login.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto('/verificar');
  await visitor.getByLabel('Código de verificação').fill(code.toLowerCase());
  await visitor.getByRole('button', { name: 'Verificar' }).click();
  await expect(visitor.getByRole('heading', { name: 'Histórico autêntico e sem alterações' })).toBeVisible();
  await expect(visitor.getByText('Troca do chuveiro')).toBeVisible();
  await expect(visitor.getByText(/^até /)).toBeVisible();
  await expect(visitor.getByText('Documentos, equipamentos e proprietários continuam como estavam na emissão.')).toBeVisible();
  await expect(visitor.getByRole('list', { name: 'Passagens de proprietário' })).toContainText('Cadastro no Zelo');

  // Conferência local do PDF: o arquivo baixado confere; um alterado, não.
  const pdfInput = visitor.getByLabel('PDF do dossiê para conferir');
  await pdfInput.setInputFiles(pdfPath);
  await expect(visitor.getByText('O arquivo é idêntico ao PDF emitido')).toBeVisible();
  const tampered = Buffer.from(readFileSync(pdfPath));
  const at = tampered.length - 10;
  tampered.writeUInt8(tampered.readUInt8(at) ^ 1, at);
  await pdfInput.setInputFiles({ name: 'alterado.pdf', mimeType: 'application/pdf', buffer: tampered });
  await expect(visitor.getByText('Este não é o PDF emitido com este código')).toBeVisible();
  await expect(visitor.getByText(/Não é assinatura digital nem certificação/)).toBeVisible();

  // Um documento guardado depois da emissão aparece como novidade.
  await api(page.request, 'POST', `/properties/${propertyId}/documents`, { type: 'insurance', title: 'Seguro novo' });
  await visitor.reload();
  await expect(visitor.getByText('O que mudou desde a emissão')).toBeVisible();
  await expect(visitor.getByText(/1 documento novo/).first()).toBeVisible();
  await expect(visitor.getByText('Seguro novo')).toHaveCount(0);

  // A visita de fora aparece na lista; o dono prorroga e libera os arquivos.
  await page.reload();
  await page.getByRole('button', { name: 'Dossiê PDF' }).click();
  await expect(page.getByText(/link válido até .* · 2 visitas/)).toBeVisible();
  await page.getByRole('button', { name: /Prazo e arquivos do link/ }).click();
  const settings = page.getByRole('dialog', { name: /Link do dossiê/ });
  await settings.getByLabel('Prazo do link').selectOption('none');
  await settings.getByLabel(/Deixar abrir os documentos/).check();
  await settings.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Link atualizado.')).toBeVisible();
  // "Máximo": 5 anos desde a emissão.
  const maxYear = new Date().getFullYear() + 5;
  await expect(page.getByText(new RegExp(`link válido até .*${maxYear} · 2 visitas.* · arquivos liberados`))).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText(new RegExp(`^até .*${maxYear}$`))).toBeVisible();

  // Revogado, a página avisa.
  await page.getByRole('button', { name: 'Revogar' }).click();
  await page.getByRole('dialog', { name: 'Revogar este dossiê?' }).getByRole('button', { name: 'Revogar' }).click();
  await expect(page.getByText('Dossiê revogado.')).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole('heading', { name: 'Este dossiê foi revogado' })).toBeVisible();
  // Revogado, ainda dá para conferir se o PDF é o emitido.
  await visitor.getByLabel('PDF do dossiê para conferir').setInputFiles(pdfPath);
  await expect(visitor.getByText('O arquivo é idêntico ao PDF emitido')).toBeVisible();
});
