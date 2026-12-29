import { expect, test } from '@playwright/test';
import { createProperty, PASSWORD, register, uniqueEmail } from './helpers';

test('profissional no celular: autocadastro, acesso pelo código e laudo com risco que vira solicitação', async ({ page, browser }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  page.on('dialog', (d) => void d.accept());

  // A engenheira se cadastra sozinha e cria o perfil: ganha o código de conexão.
  await page.goto('/criar-conta');
  await page.getByLabel('Seu nome').fill('Bia Souza');
  await page.getByLabel('E-mail').fill(uniqueEmail('engenheira'));
  await page.getByLabel('Senha', { exact: true }).fill(PASSWORD);
  await page.getByRole('checkbox', { name: /Sou profissional/ }).check();
  await page.getByRole('checkbox', { name: /Li e aceito/ }).check();
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page).toHaveURL(/\/app\/profissional/);
  await page.getByRole('button', { name: 'Criar perfil' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Profissão').selectOption('engineer');
  await dialog.getByLabel('Conselho').selectOption('crea');
  await dialog.getByLabel('Número do registro').fill('5061234567');
  await dialog.getByLabel('Estado').selectOption('SP');
  await dialog.getByRole('button', { name: 'Criar perfil' }).click();
  await expect(page.getByText('Perfil profissional criado.')).toBeVisible();
  await expect(page.getByText('CREA-SP 5061234567')).toBeVisible();
  const code = (await page.locator('code').first().innerText()).trim();
  expect(code).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);

  // O proprietário digita o código e dá acesso, sem precisar do e-mail dela.
  const owner = await (await browser.newContext({ viewport: { width: 375, height: 812 } })).newPage();
  owner.on('dialog', (d) => void d.accept());
  await register(owner, 'Seu Antônio', uniqueEmail('dono'));
  const propertyId = await createProperty(owner, 'Casa do laudo');
  await owner.goto(`/app/imoveis/${propertyId}?abrir=pessoas`);
  dialog = owner.getByRole('dialog');
  await dialog.getByLabel('Código do profissional').fill(code.toLowerCase().replace('-', ' '));
  await dialog.getByRole('button', { name: 'Conferir' }).click();
  await expect(dialog.getByText('Bia Souza')).toBeVisible();
  await dialog.getByRole('button', { name: 'Dar acesso' }).click();
  await expect(owner.getByText('Bia Souza agora tem acesso como profissional.')).toBeVisible();

  // No painel dela, o imóvel do cliente; dentro dele, nada do financeiro, dos seguros ou da locação.
  await page.reload();
  await page.getByRole('link', { name: /Casa do laudo/ }).click();
  await expect(page).toHaveURL(new RegExp(`/app/imoveis/${propertyId}`));
  await expect(page.getByText(/Você cuida deste imóvel como profissional/)).toBeVisible();
  for (const tab of ['Gastos', 'Seguros', 'Locação']) {
    await expect(page.getByRole('link', { name: tab, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /pessoas|Compartilhar/ })).toHaveCount(0);

  // Inspeção técnica: um problema classificado como crítico, o resto em bom estado.
  await page.getByRole('link', { name: 'Vistorias', exact: true }).click();
  await page.getByRole('button', { name: 'Inspeção técnica' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Registro (CREA, CAU)')).toHaveValue('CREA-SP 5061234567');
  await dialog.getByRole('button', { name: 'Começar inspeção' }).click();
  await expect(page).toHaveURL(/\/app\/vistorias\//);
  await expect(page.getByRole('heading', { name: 'Inspeção técnica' })).toBeVisible();

  const structure = page.getByRole('group', { name: /^Estado de Estrutura/ });
  await structure.getByRole('button', { name: 'Danificado' }).click();
  await expect(page.getByText(/falta o risco de 1/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Finalizar' })).toBeDisabled();
  await page.getByRole('group', { name: /^Risco de Estrutura/ }).getByRole('button', { name: 'Crítico' }).click();
  await expect(page.getByRole('group', { name: /^Risco de Estrutura/ }).getByRole('button', { name: 'Crítico' })).toHaveAttribute('aria-pressed', 'true');

  const good = page.getByRole('button', { name: 'Bom', exact: true });
  const total = await good.count();
  for (let i = 0; i < total; i++) {
    const button = good.nth(i);
    if ((await button.getAttribute('aria-pressed')) === 'true') continue;
    // O grupo da estrutura já tem estado: pula.
    const group = button.locator('xpath=..');
    if (/Estrutura/.test((await group.getAttribute('aria-label')) ?? '')) continue;
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('button', { name: 'Finalizar' }).click();
  await expect(page.getByText('Laudo finalizado.')).toBeVisible();
  await expect(page.getByText(/1 crítico, 0 médio, 0 mínimo/)).toBeVisible();

  // O crítico vira solicitação de prioridade alta, ligada ao item do laudo.
  await page.getByRole('button', { name: 'Abrir solicitações' }).click();
  await expect(page.getByText('1 solicitação aberta.')).toBeVisible();
  await page.getByRole('link', { name: 'Ver a solicitação' }).click();
  await expect(page).toHaveURL(/\/app\/solicitacoes\//);
  await expect(page.getByRole('heading', { name: /Estrutura/ })).toBeVisible();
  // Orçamentos são dinheiro do proprietário: a profissional não os vê.
  await expect(page.getByText('Orçamentos', { exact: true })).toHaveCount(0);

  // O proprietário vê a solicitação aberta pelo laudo.
  await owner.goto(`/app/imoveis/${propertyId}?aba=solicitacoes`);
  await expect(owner.getByText(/Estrutura \(trincas, fissuras, armaduras\) \(Sistemas\)/)).toBeVisible();
});
