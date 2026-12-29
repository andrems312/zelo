import { expect, test } from '@playwright/test';
import { createProperty, lastEmailTo, linkFrom, PASSWORD, register, uniqueEmail } from './helpers';

test('locação no celular: contrato, aluguel marcado à mão, vistoria finalizada e o inquilino só com o que é dele', async ({ page, browser }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  page.on('dialog', (d) => void d.accept());
  await register(page, 'Dona Rita', uniqueEmail('locadora'));
  const propertyId = await createProperty(page, 'Casa alugada');

  await page.goto(`/app/imoveis/${propertyId}?aba=locacao`);
  await page.getByRole('button', { name: 'Cadastrar contrato' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome do inquilino').fill('Caio Lima');
  const today = await dialog.getByLabel('Início da locação').inputValue();
  await dialog.getByLabel('Primeiro vencimento').fill(today);
  await dialog.getByLabel('Aluguel (R$ por mês)').fill('2.500,00');
  await dialog.getByRole('button', { name: 'Cadastrar contrato' }).click();
  await expect(page.getByText('Contrato cadastrado.')).toBeVisible();
  await expect(page.getByText(/R\$\s2\.500,00 por mês/)).toBeVisible();

  // O Zelo não cobra: o mês recebido é marcado à mão e entra no financeiro.
  await page.getByRole('button', { name: 'Marcar recebido' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Marcar como recebido' }).click();
  await expect(page.getByText(/marcado como recebido/)).toBeVisible();
  await expect(page.getByText(/R\$\s2\.500,00 recebidos/)).toBeVisible();
  await page.goto(`/app/imoveis/${propertyId}?aba=gastos`);
  await expect(page.getByText(/R\$\s2\.500,00 em entradas/)).toBeVisible();

  // Vistoria de entrada: avalia item por item e finaliza com a impressão digital.
  await page.goto(`/app/imoveis/${propertyId}?aba=locacao`);
  await page.getByRole('button', { name: 'Vistoria de entrada' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Começar vistoria' }).click();
  await expect(page).toHaveURL(/\/app\/vistorias\//);
  const good = page.getByRole('button', { name: 'Bom', exact: true });
  // Conta só depois de a vistoria carregar: logo após a navegação a lista ainda está vazia.
  await expect(good.first()).toBeVisible();
  const count = await good.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    await good.nth(i).click();
    await expect(good.nth(i)).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.getByText(`${count} de ${count} avaliados`)).toBeVisible();
  await page.getByRole('button', { name: 'Finalizar' }).click();
  await expect(page.getByText('Vistoria finalizada.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Baixar laudo em PDF' })).toBeVisible();
  await expect(page.getByText(/Impressão digital \(SHA-256\)/)).toBeVisible();

  // O inquilino entra pelo convite do contrato.
  await page.goto(`/app/imoveis/${propertyId}?aba=locacao`);
  await page.getByRole('button', { name: 'Convidar inquilino' }).click();
  const tenantEmail = uniqueEmail('inquilino');
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('E-mail do inquilino').fill(tenantEmail);
  await dialog.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(page.getByText(`Convite enviado para ${tenantEmail}`).first()).toBeVisible();

  const tenant = await (await browser.newContext({ viewport: { width: 375, height: 812 } })).newPage();
  await tenant.goto(linkFrom((await lastEmailTo(tenantEmail, /convidou você/)).text));
  await expect(tenant.getByText('Inquilino:')).toBeVisible();
  await tenant.getByRole('link', { name: 'Criar conta grátis' }).click();
  await tenant.getByLabel('Seu nome').fill('Caio Lima');
  await tenant.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await tenant.getByRole('checkbox', { name: /Li e aceito/ }).check();
  await tenant.getByRole('button', { name: 'Criar conta' }).click();
  await tenant.getByRole('button', { name: 'Aceitar convite' }).click();

  await expect(tenant).toHaveURL(new RegExp(`/app/imoveis/${propertyId}`));
  await expect(tenant.getByText('Você mora aqui de aluguel')).toBeVisible();
  await expect(tenant.getByText('Uma vistoria espera a sua ciência')).toBeVisible();
  // Nada do que é do proprietário.
  for (const tab of ['Gastos', 'Documentos', 'Histórico', 'Seguros', 'Plano']) {
    await expect(tenant.getByRole('link', { name: tab, exact: true })).toHaveCount(0);
  }
  await expect(tenant.getByRole('button', { name: /pessoas|Compartilhar/ })).toHaveCount(0);

  await tenant.getByRole('link', { name: /Vistoria de entrada/ }).click();
  await tenant.getByLabel('Ressalvas (opcional)').fill('Tudo conforme.');
  await tenant.getByRole('button', { name: 'Dar ciência' }).click();
  await expect(tenant.getByText('Ciência registrada.')).toBeVisible();
  await expect(tenant.getByText('Ressalvas: Tudo conforme.')).toBeVisible();

  const overflow = await tenant.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
