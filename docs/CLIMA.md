# Clima no Zelo (Fase 7)

## O que existe hoje

**Calendário de chuvas por estado**, embutido no código (`packages/shared/src/climate.ts`):

- não chama serviço externo, não tem custo e não manda a localização do imóvel para ninguém;
- cada UF tem o período em que se concentra a chuva do ano. Onde há dois regimes (litoral e sertão do Nordeste, litoral e interior da Bahia), vale o do litoral e uma nota avisa. SC e RS não têm estação: a chuva se distribui pelo ano;
- **plano novo:** calhas, telhado, vedações, fachada, madeira externa e inspeção de trincas caem 20 dias antes da próxima época de chuvas, quando isso cabe no primeiro intervalo da tarefa;
- **aba Plano:** até 120 dias antes das chuvas aparece "As chuvas começam em…", com o que vence durante as chuvas e o botão "Antecipar para…". O cartão avisa que é uma referência aproximada e não previsão do tempo.

É um lembrete de manutenção, não meteorologia. Por isso a referência por estado basta e não precisa de rede.

## Fontes avaliadas para previsão e alertas (dezembro de 2026)

| Fonte | Custo | Uso comercial | Cobertura no Brasil | Limites e regras | Veredito |
|---|---|---|---|---|---|
| **MET Norway** (api.met.no, Locationforecast 2.0) | Grátis, sem chave | **Sim**, CC BY 4.0 e NLOD 2.0, citando a MET Norway | Global (modelo ECMWF fora da Escandinávia), resolução grosseira fora da Noruega | User-Agent identificado obrigatório (senão 403). Respeitar cache e `Expires`: desde 05/11/2026, mínimo de 3 h fora da região nórdica. Pede que apps de navegador passem por um servidor próprio. Bloqueia quem abusa | **Melhor opção gratuita** para previsão, se um dia for ligada |
| **Open-Meteo** | Grátis | **Não** no plano grátis (só uso não comercial). Uso comercial só por assinatura paga | Global, boa | Menos de 10 mil chamadas por dia, 5 mil por hora e 600 por minuto | Descartada: o Zelo é comercial e o plano que serve é pago |
| **INMET**, avisos meteorológicos | Grátis (órgão público) | Dado público; o INMET diz que o uso é de responsabilidade de quem usa | Brasil, por município e polígono, oficial | Avisos em CAP (padrão internacional) em alertas2.inmet.gov.br; há um feed RSS (apiprevmet3.inmet.gov.br/avisos/rss) **sem documentação oficial**, sem limite publicado e sem garantia | Promissora para **alertas** (chuva forte, vendaval, granizo). Exige confirmar com o INMET antes de depender dela |
| **Defesa Civil**, IDAP | Grátis | Público por portaria (alertas em CAP "devem permanecer públicos") | Brasil, por município | Nenhum endpoint documentado. Ficou fora do ar em out/2025 | Ainda não há como integrar com segurança |
| **CPTEC/INPE**, XML de previsão por cidade | Grátis | **Não** sem autorização: o CPTEC pede citação e veda uso comercial sem autorização | Brasil, por cidade | O serviço XML antigo tem disponibilidade incerta | Descartada sem autorização formal |
| **BrasilAPI** (proxy do CPTEC) | Grátis | Herda a restrição do CPTEC | Brasil | Projeto comunitário, sem SLA | Descartada pelo mesmo motivo |

## Por que não ligamos previsão agora

1. **Custo:** a única opção boa e comercial de graça é a MET Norway. Ela não cobra, mas é uma dependência externa sem SLA.
2. **Privacidade:** previsão exige coordenada. Mandar o endereço do imóvel para fora seria um fluxo novo de dados pessoais. Se for ligada, deve mandar **só o centro do município** (pouca precisão de propósito), nunca o endereço.
3. **Valor:** o que mais protege o imóvel é a manutenção **antes** da estação. O calendário embutido já cobre isso. A previsão de dias ajuda pouco no plano; o que agrega é o **alerta de evento severo** ("vendaval amanhã: confira telhas e calhas; depois, registre os danos para o seguro").

## Como ligar no futuro (decisão do dono do produto)

- **Alertas severos do INMET** (recomendado primeiro): ler o CAP ou RSS uma vez por hora num job, casar o polígono ou o município com o município do imóvel, e criar um aviso "Alerta do INMET para a sua cidade", com o que conferir antes e depois. Antes disso, confirmar com o INMET a estabilidade e as regras de uso do feed.
- **Previsão da MET Norway** (opcional): chamada só do servidor, com User-Agent `Zelo/<versão> <e-mail de contato>`, cache por município de 3 h ou mais, coordenada do centro do município e a atribuição "Dados: MET Norway" na tela.
- Nos dois casos: chave de ambiente desligada por padrão (como `AI_PROVIDER=none`), simulador para testes e e2e, e nenhuma chamada de rede nos testes.

Fontes: [termos da Open-Meteo](https://open-meteo.com/en/terms), [preços da Open-Meteo](https://open-meteo.com/en/pricing), [termos da MET Norway](https://docs.api.met.no/doc/TermsOfService), [licença da MET Norway](https://docs.api.met.no/doc/License), [notícias da api.met.no](https://api.met.no/blog), [avisos do INMET](https://portal.inmet.gov.br/servicos/avisos-especiais), [aviso ou alerta, pelo INMET](https://portal.inmet.gov.br/noticias/aviso-meteorol%C3%B3gico-e-alerta-entenda-a-diferenca), [Portaria MIDR 2.458/2026](https://www.lex.com.br/portaria-midr-no-2-458-de-30-de-julho-de-2026/), [serviço do INPE no gov.br](https://www.gov.br/pt-br/servicos/consultar-previsao-numerica-de-tempo-e-clima-inpe).
