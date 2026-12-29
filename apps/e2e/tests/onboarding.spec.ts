import { expect, test } from '@playwright/test';
import { lastEmailTo, linkFrom, register, uniqueEmail } from './helpers';

test('nova conta: cadastra o imóvel pelo assistente e segue os primeiros passos', async ({ page }) => {
  const email = uniqueEmail('novo');
  await register(page, 'Rita Alves', email);
  await expect(page.getByRole('heading', { name: 'Comece cadastrando seu imóvel' })).toBeVisible();

  // Assistente de 3 etapas.
  await page.getByRole('link', { name: 'Cadastrar imóvel' }).click();
  await page.getByRole('radio', { name: 'Casa' }).click();
  await page.getByLabel('Nome do imóvel').fill('Casa da Serra');
  await page.getByLabel('Cidade (opcional)').fill('Petrópolis');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'O que existe no seu imóvel?' })).toBeVisible();
  await page.getByRole('button', { name: 'Ver meu plano' }).click();
  await page.getByRole('button', { name: 'Criar meu plano' }).click();
  await expect(page.getByRole('heading', { name: 'Casa da Serra' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Plano' })).toHaveAttribute('aria-current', 'page');

  // Imóvel novo: passaporte vazio e sem "em dia" (ainda não há histórico).
  await expect(page.getByText('Sem histórico ainda')).toBeVisible();
  await page.getByRole('button', { name: 'Passaporte 0% completo', exact: true }).click();
  const passport = page.getByRole('dialog', { name: 'Passaporte do imóvel' });
  // Identificação (4), documentos (3), história (2) e cuidados (seguro e vistoria).
  await expect(passport.getByRole('listitem')).toHaveCount(11);
  await expect(passport.getByRole('button', { name: 'Conferi os dados' })).toBeVisible();
  await passport.getByRole('link', { name: 'Completar: Habite-se' }).click();
  await expect(passport).toBeHidden();
  await expect(page.getByRole('link', { name: 'Documentos' })).toHaveAttribute('aria-current', 'page');

  // Na tela inicial, a lista de primeiros passos mostra o que falta.
  await page.getByRole('link', { name: 'Início' }).first().click();
  const steps = page.getByRole('progressbar', { name: 'Progresso dos primeiros passos' });
  await expect(steps).toHaveAttribute('aria-valuenow', '1');

  // Confirma o e-mail pelo link recebido.
  const mail = await lastEmailTo(email);
  await page.goto(linkFrom(mail.text));
  await expect(page.getByText(/e-mail confirmado/i)).toBeVisible();
  await page.goto('/app');
  await expect(steps).toHaveAttribute('aria-valuenow', '2');

  // O passo de documentos leva à aba Documentos.
  await page.getByRole('link', { name: 'Guardar documento' }).click();
  await expect(page.getByRole('link', { name: 'Documentos' })).toHaveAttribute('aria-current', 'page');
  await page.goto('/app');

  // O atalho leva direto à aba certa.
  await page.getByRole('link', { name: 'Cadastrar equipamento' }).click();
  await expect(page.getByRole('link', { name: 'Equipamentos' })).toHaveAttribute('aria-current', 'page');

  // Fechar a lista vale para as próximas visitas.
  await page.goto('/app');
  await page.getByRole('button', { name: 'Ocultar primeiros passos' }).click();
  await expect(steps).toBeHidden();
  await page.reload();
  await expect(page.getByText('O que fazer agora').or(page.getByText('Tudo em dia!'))).toBeVisible();
  await expect(steps).toBeHidden();
});

test('área logada exige login e volta para onde a pessoa ia', async ({ page }) => {
  const email = uniqueEmail('volta');
  await register(page, 'Caio', email);
  await page.getByRole('button', { name: /Caio/ }).click();
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await page.waitForURL(/\/entrar|\/$/);

  await page.goto('/app/agenda');
  await expect(page).toHaveURL(/\/entrar\?redirect=/);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('senha-errada-123');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByText(/e-mail ou senha/i)).toBeVisible();
  await page.getByLabel('Senha', { exact: true }).fill('casa-azul-2026!');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page).toHaveURL(/\/app\/agenda/);
});
