import { useEffect } from 'react';

const BRAND = 'Zelo';

/**
 * Título da aba para cada tela. Ajuda quem tem várias abas abertas e, principalmente,
 * quem usa leitor de tela: ao navegar, o título novo é anunciado.
 * `null` = a própria tela define o título (ex.: o nome do imóvel).
 */
const TITLES: [RegExp, string | null][] = [
  [/^\/$/, 'O histórico digital do seu imóvel'],
  [/^\/entrar$/, 'Entrar'],
  [/^\/criar-conta$/, 'Criar conta'],
  [/^\/esqueci-senha$/, 'Esqueci a senha'],
  [/^\/redefinir-senha$/, 'Nova senha'],
  [/^\/verificar-email$/, 'Confirmar e-mail'],
  [/^\/convite$/, 'Convite'],
  [/^\/convite-administradora$/, 'Convite da administradora'],
  [/^\/convite-edificio$/, 'Confirmar edifício'],
  [/^\/verificar(\/[^/]+)?$/, 'Verificar dossiê'],
  [/^\/termos$/, 'Termos de uso'],
  [/^\/privacidade$/, 'Política de privacidade'],
  [/^\/app$/, 'Início'],
  [/^\/app\/imoveis$/, 'Imóveis'],
  [/^\/app\/imoveis\/novo$/, 'Cadastrar imóvel'],
  [/^\/app\/imoveis\/[^/]+$/, null],
  [/^\/app\/imoveis\/[^/]+\/transferencia$/, null],
  [/^\/app\/imoveis\/[^/]+\/importar$/, 'Importar'],
  [/^\/app\/importacoes\/[^/]+$/, null],
  [/^\/app\/agenda$/, 'Agenda'],
  [/^\/app\/solicitacoes$/, 'Solicitações'],
  [/^\/app\/notificacoes$/, 'Notificações'],
  [/^\/app\/solicitacoes\/[^/]+$/, null],
  [/^\/app\/configuracoes$/, 'Configurações'],
  [/^\/app\/profissional$/, 'Clientes'],
  [/^\/app\/carteira$/, 'Carteira'],
  [/^\/app\/conectar$/, 'Dar acesso a um profissional'],
];

export function formatTitle(title: string) {
  return `${title} · ${BRAND}`;
}

/** Título para um caminho; `undefined` se a tela define o próprio título. */
export function titleForPath(pathname: string): string | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const match = TITLES.find(([re]) => re.test(path));
  if (!match) return formatTitle('Página não encontrada');
  return match[1] === null ? undefined : formatTitle(match[1]);
}

/** Para telas cujo título depende dos dados (ex.: o nome do imóvel). */
export function usePageTitle(title: string | undefined) {
  useEffect(() => {
    if (title) document.title = formatTitle(title);
  }, [title]);
}
