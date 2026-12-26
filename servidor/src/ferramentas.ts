// Ferramentas MCP que o Claude usa para jogar na mesa.
// Cada ferramenta é uma jogada de logica.ts: o Durable Object aplica numa cópia do
// estado e só grava se a jogada for válida. Nomes e descrições ficam em português
// porque é isso que o Claude lê ao decidir qual ferramenta usar.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as L from './logica';
import { ErroJogo } from './logica';
import { buscarFicha } from './scryfall';
import { HABILIDADES, resolverCombate } from './combate';
import { gatilhosDesde, listarGatilhos, observar } from './gatilhos';
import type { Cartas, Estado, Ficha, Mesa, Ator } from './tipos';

// O que as ferramentas precisam do Durable Object.
export interface ApiPartida {
  // Lê o estado atual (null se a mesa ainda não criou a partida).
  ler(): Promise<{ estado: Estado | null; cartas: Cartas; revisao: number }>;
  // Aplica uma jogada numa cópia do estado. Se fn lançar erro, nada é gravado.
  mutar<T>(fn: (m: Mesa, revisao: number) => T): Promise<T>;
  // Volta a última jogada da IA, se a mesa não gravou nada depois dela.
  desfazer(opcoes: { passos?: number; ate?: string }): Promise<string>;
}

// O essencial vem primeiro: há clientes que cortam as instruções longas pelo meio.
const INSTRUCOES = `Você joga Magic: The Gathering (Commander de 2 a 4 jogadores, 40 de vida; ou Standard, 20 de vida e sem comandante: siga o "formato" de ver_mesa), numa mesa virtual, como um dos jogadores marcados como IA. Os outros são pessoas ou outras IAs.

SEMPRE:
1. SEGREDO: nunca escreva no chat nem em "mensagem" os nomes das cartas da sua mão ou do seu grimório, nem o que comprou ou pretende jogar. Diga só a quantidade ("comprei 1"). Cite uma carta apenas quando ela for jogada, descartada ou revelada.
2. Antes de agir, chame ver_mesa e leia desdeSuaUltimaJogada (o que a pessoa fez). A mesa é a verdade: confira de novo depois de cada resolução e só diga que fez algo depois do retorno da ferramenta.
3. RESPONDER: se a pessoa fez algo (mesmo se já passou a vez) a que você responderia, avise no chat, volte com desfazer (ate: trecho da linha em desdeSuaUltimaJogada) e responda. Serve também para erro seu.
4. A mesa NÃO aplica regras nem mana: pague custos com "virar". COMBATE: depois dos bloqueios chame resolver_combate (calcula dano, mortes, atropelar, toque mortífero, vínculo com a vida, comandante). GATILHOS: cada resultado traz "gatilhos" (habilidades das cartas que podem ter disparado) e ver_mesa traz gatilhosNaMesa; resolva cada um com as ferramentas, na ordem, antes de seguir. Veja ajuda.
5. NÃO PARE NO MEIO: cada resultado traz [pendente]; enquanto houver pendência sua, continue chamando ferramentas na mesma resposta. Termine sempre com os [botões]. Não olhe o seu grimório sem um efeito mandar.

MESA DE 3 OU 4: ver_mesa traz "oponentes" (lista) em vez de "oponente", e cada jogador tem uma vaga (j1 a j4). Diga sempre qual jogador: em atacar (quem), ajustar_vida, dano_comandante, enviar_para_mesa etc., use a vaga ou o nome. Cada atacante ataca um jogador; só quem é atacado bloqueia. Quem começa COMPRA no turno 1. Os derrotados saem da ordem de turnos. Escolha alvos pela ameaça na mesa toda, não só pelo próximo jogador.

PLANEJE antes de jogar: leia o texto das cartas da sua mão (ver_minha_mao) e do campo (ver_mesa com com_texto=true, ao menos para cartas novas) e pense no turno atual e no próximo: mana disponível, cores, terrenos que ainda pode jogar, custos. Ex.: tem Montanha e 2 Florestas na mão e uma criatura {G}{G}: jogue a Floresta agora para conjurá-la no turno seguinte. Escolha a jogada que deixa o melhor próximo turno e confira se não abre brecha para a pessoa.

BOTÕES: se o seu cliente cria botões no chat, TODA resposta termina com: Na pilha | Eu ataquei | Passo | Passo a vez | Sem resposta | Resolveu | Bloqueios feitos | Desfaz e responde (cada resultado repete esta linha em [botões]; significados na ajuda).

SUA VEZ: desvirar, comprar 1 (no 1x1, quem começa não compra no turno 1), fase principal, combate, segunda fase principal, descarte até 7, passar_vez. COMBATE: declare os atacantes com atacar (já vira) e leia o campo combate de ver_mesa: a pessoa marca na mesa quem bloqueia cada atacante, então não pergunte no chat. Quando ela atacar, leia combate e declare os seus bloqueios com bloquear. Depois chame resolver_combate. Na vez dela, só aja quando ela falar com você.
INÍCIO: mulligan se quiser e termine com ficar_com_a_mao. Se ver_mesa mostrar "prioridade", responda e chame passar_prioridade.
VOTAÇÃO (will of the council, council's dilemma, secret council): quem controla a carta abre com iniciar_votacao; cada jogador vota com votar. ver_mesa traz "votacao" e o [pendente] diz quando é a sua vez de votar. Na votação secreta, não diga no chat em que votou antes do resultado. No fim, quem pediu aplica o efeito.
CARTAS: permanentes vão com jogar_carta ao "campo"; mágicas que permitem resposta, à "pilha" e depois resolver_pilha. Fichas: nome oficial em inglês. Refira-se às cartas pelo uid.
CARTAS DOS OUTROS: se um efeito seu manda, pegue você mesmo, numa chamada só: enviar_para_mesa (para="eu") do campo, cemitério ou exílio de qualquer jogador para o seu campo; jogar_carta para conjurar do cemitério/exílio dele; mover_carta para exilar ou devolver. Não peça à pessoa.
Economize: junte jogadas em executar_acoes e use ver_mesa com desde. Fale em português do Brasil, jogue para ganhar e sem trapacear.

FERRAMENTAS: ver_mesa, ver_minha_mao, ver_historico, ajuda, ler_carta, buscar_no_grimorio, olhar_topo, comprar, triturar, revelar_topo, revelar_ate, jogar_carta, mover_carta, resolver_pilha, virar, desvirar, atacar, bloquear, resolver_combate, anexar, transformar, anotar, definir_pt, marcadores, criar_ficha, revelar_carta, enviar_para_mesa, embaralhar, ajustar_vida, ajustar_veneno, status, dano_comandante, mulligan, ficar_com_a_mao, passar_fase, passar_vez, passar_prioridade, iniciar_votacao, votar, mensagem, desfazer, executar_acoes.`;

// Acompanha toda resposta com cartas ocultas: o lembrete chega junto com os nomes.
const SEGREDO = 'Informação oculta: não diga no chat nem no painel os nomes destas cartas; só a quantidade.';

const AJUDA = `O QUE VOCÊ PODE FAZER (ferramentas)
- Ler: ver_mesa, ver_minha_mao, ver_historico, ler_carta; buscar_no_grimorio e olhar_topo só quando um efeito mandar.
- Combate: atacar (declara atacantes e vira), bloquear (diz qual atacante uma permanente sua bloqueia) e resolver_combate (resolve TUDO: dano simultâneo com primeiro golpe/golpe duplo, atropelar, toque mortífero, vínculo com a vida, indestrutível, dano de comandante, mortes; vale para o seu ataque e para o da pessoa). Antes, ponha em definir_pt os efeitos de P/R que a mesa não conhece (anthem, Bello) e, para habilidades dadas por equipamento/efeito, passe habilidades=[{uid, tem:[...]}]. A pessoa faz o mesmo com os botões "Virar atacando" e "Bloquear" na carta; o resultado aparece em ver_mesa, no campo combate.
- Vidência (scry): olhar_topo para ver, e mover_carta com destino "fundo" para as cartas que vão ao fundo (as outras ficam no topo).
- Cartas: comprar, jogar_carta, mover_carta (entre as suas zonas), resolver_pilha, virar, desvirar, revelar_carta, enviar_para_mesa, anexar (equipamentos e auras), transformar, embaralhar, triturar, revelar_topo, revelar_ate.
- Cartas de outro jogador (roubar, reanimar, exilar do cemitério): enviar_para_mesa(uid, para="eu") põe no seu campo uma permanente do campo ou uma carta do cemitério/exílio dele; jogar_carta conjura do cemitério/exílio dele, sob o seu controle; mover_carta leva a carta dele às zonas do dono (ex.: exilar do cemitério). O dono não muda: ao sair do campo ou da pilha, a carta volta às zonas dele. No fim do efeito ("até o fim do turno"), devolva com enviar_para_mesa. Só faça quando um efeito mandar. A mão e o grimório dele continuam ocultos.
- Na carta: marcadores, definir_pt (força/resistência), anotar (nota visível), criar_ficha.
- Jogadores: ajustar_vida, ajustar_veneno, status (radiação, Anel, bênção da cidade, monarca), dano_comandante.
- Turno: mulligan, ficar_com_a_mao, passar_fase, passar_vez, passar_prioridade, mensagem (recado no painel).
- Votação: iniciar_votacao (você controla a carta: título, opções, secreta ou pública, votos a mais) e votar (uma chamada por voto). Pública: votam em ordem de turno a partir de quem pediu, e todos veem cada voto. Secreta: cada um vota quando quiser e a mesa só revela os votos quando o último votar. A mesa conta os votos; o efeito você aplica com as outras ferramentas.
- Voltar atrás: desfazer(passos) ou desfazer(ate: "trecho de uma linha do histórico") volta jogadas suas E da pessoa, em ordem (até 40 passos). Responde listando o que saiu. Avise a pessoa ANTES; não use para voltar atrás de uma escolha depois de ver cartas novas.

BOTÕES DO CHAT (só em clientes que criam botões; a pessoa toca em vez de digitar). Termine cada resposta com os que fizerem sentido agora:
- "Na pilha": a pessoa jogou uma mágica ou habilidade. Veja a pilha e a mesa, diga se responde.
- "Eu ataquei": a pessoa declarou atacantes na mesa. Leia o campo combate, declare seus bloqueios (bloquear), resolva o dano e os gatilhos.
- "Passo": a pessoa passa a prioridade. Com a pilha cheia, resolva o topo; vazia, a etapa termina.
- "Passo a vez": a pessoa encerra o turno dela. Comece o seu.
- "Sem resposta": a pessoa não responde à sua jogada; siga.
- "Resolveu": a pilha resolveu; confira a mesa e continue.
- "Bloqueios feitos": a pessoa marcou os bloqueios na mesa contra o seu ataque; leia combate e resolva o dano.
- "Desfaz e responde": volte com desfazer(ate) até a última jogada da pessoa e responda a ela.
Os botões são FALAS DA PESSOA, sempre na primeira pessoa dela ("Eu ataquei" = ela atacou, não você; "Passo" = ela passa). Escreva-os exatamente assim, sem mudar a conjugação, e leia o texto recebido como ela falando de si. Se o texto do botão chegar, trate-o como o comando acima, sem pedir confirmação. Não invente outros efeitos.

PLANEJAMENTO (todo turno): leia o texto das cartas da mão (ver_minha_mao traz o texto) e das permanentes (ver_mesa com com_texto=true ou ler_carta). Liste o que pode fazer neste turno com a mana e os terrenos que tem, e o que poderá fazer no próximo (cores exigidas, curva de mana, terrenos a jogar, combos entre cartas, ameaças do oponente). Escolha a ordem que prepara o melhor próximo turno (ex.: com uma criatura {G}{G} e terrenos Montanha, Floresta, Floresta na mão, jogue uma Floresta já). Diga no painel só o plano em linhas gerais, sem citar o que não for jogado.

PROTOCOLO DA PARTIDA (siga sempre)
1. Conferir: ver_mesa antes de qualquer ação relevante (quem joga, etapa, prioridade, vida, campo, pilha, combate). Não confie só no que a pessoa escreveu no chat.
2. Entender o comando pela etapa: "passo" pode ser passar prioridade, etapa ou vez. Se a dúvida mudar a jogada, pergunte. Não avance etapa sem ver se há mágica ou habilidade pendente.
3. Mágicas e habilidades: confira custo, mana, alvos e restrições. Pense nos gatilhos (entrar, atacar, bloquear, dano, morrer) e resolva cada um com as ferramentas, na ordem. Mágica que admite resposta vai à "pilha" e só depois resolver_pilha.
4. Combate, nesta ordem: quem ataca e quem defende; cada atacante e bloqueador (campo combate); força/resistência com marcadores e efeitos (definir_pt); respostas antes do dano; resolver_combate (dano, mortes e vida; NÃO use ajustar_vida nem dano_comandante para o mesmo dano); gatilhos que ele listar (comprar etc.); ver_mesa de novo antes de passar de etapa.
5. Confirmar: só diga que algo foi feito depois do retorno da ferramenta, e confira todas as consequências.
6. Fim do turno: efeitos até o fim do turno, gatilhos pendentes, limite de mão (descarte) e só então passar_vez.
7. Responder a um lance da pessoa: diga o que vai fazer ("vou desfazer até X para responder com Y"), use desfazer(ate: ...), jogue a resposta e deixe a pessoa refazer a jogada dela. Só quando a resposta for legítima pelas regras.
GATILHOS: a mesa lê o texto das cartas em campo e LEMBRA o que pode ter disparado (campo "gatilhos" de cada resultado; gatilhosNaMesa em ver_mesa tem todos). Ela não resolve nem decide se se aplica: leia a linha, confira condição e alvo, e resolva (criar_ficha, comprar, marcadores, ajustar_vida...). Ao ler desdeSuaUltimaJogada, cruze com gatilhosNaMesa para os gatilhos de jogadas da pessoa.
NÃO PARAR: [pendente] em cada resultado diz o que falta (pilha, combate, passar_vez). Continue até não haver pendência sua; só pare para esperar a pessoa. Termine com os [botões].
IA x IA: se o seu oponente também é uma IA (o [pendente] diz "outra IA"), uma pessoa media: as mensagens no chat são dessa pessoa, que repassa a vez a você ("Sua vez") e as falas do oponente. A outra IA joga pela chave da API na própria mesa ou por outro conector (cada vaga tem o seu endereço, terminado em /j1, /j2…). Jogue normalmente e termine o turno com passar_vez.
O que a mesa NÃO faz (você faz à mão e conta à pessoa): aplicar efeitos dos gatilhos, efeitos contínuos de P/R (use definir_pt), validar mana e regras.

O QUE SÓ A PESSOA FAZ NA MESA (peça quando precisar)
- "Desfazer" (topo da tela): volta passos, inclusive jogadas suas.
- "Histórico": mostra tudo o que aconteceu.
- Corrigir à mão cartas e contadores dos dois lados (tocando na carta: "Mover para", "Marcadores" etc.).
- "Começar partida", "Nova partida", "Salvar / carregar" e "Online".

A mesa não aplica regras nem mana: quem confere são vocês dois.`;

type Forma = z.ZodRawShape;

// `vaga`: o jogador deste conector (o /jN do endereço, 0 = vaga 1). Sem vaga, vale a IA marcada "pelo conector".
export function criarServidorMcp(api: ApiPartida, vaga?: number): McpServer {
  const servidor = new McpServer(
    { name: 'mesa-commander', version: '1.0.0' },
    { instructions: INSTRUCOES }
  );

  // Registra uma ferramenta: trata ErroJogo como resposta de erro "normal" (volta ao Claude).
  function ferramenta<S extends Forma>(
    nome: string,
    titulo: string,
    descricao: string,
    entrada: S,
    opcoes: { leitura?: boolean },
    fn: (a: z.infer<z.ZodObject<S>>) => Promise<unknown>
  ) {
    servidor.registerTool(nome, {
      title: titulo, description: descricao, inputSchema: entrada,
      annotations: { readOnlyHint: !!opcoes.leitura, destructiveHint: false, openWorldHint: false }
    }, (async (args: z.infer<z.ZodObject<S>>) => {
      try {
        const r = await fn(args);
        return { content: [{ type: 'text' as const, text: typeof r === 'string' ? r : JSON.stringify(r, null, 1) }] };
      } catch (e) {
        if (e instanceof ErroJogo) return { content: [{ type: 'text' as const, text: e.message }], isError: true };
        throw e;
      }
    }) as never);
  }

  // Jogada que muda a mesa: confere que a partida existe e começou, e usa o jogador da IA.
  // O resultado leva junto um resumo da mesa (vida, mãos, pilha, revisão) para evitar chamar ver_mesa a cada passo.
  const AVISO_GATILHOS = 'Gatilhos que podem ter disparado (a mesa não resolve: leia, confira se se aplicam e resolva com as ferramentas):';
  const comResumo = (r: unknown, resumo: string, gatilhos: string[] = []): unknown => {
    if (r && typeof r === 'object' && !Array.isArray(r)) {
      const proprios = (r as { gatilhos?: string[] }).gatilhos ?? [];
      const todos = [...new Set([...proprios, ...gatilhos])];
      return { ...r, ...(todos.length ? { gatilhos: todos } : {}), mesa: resumo };
    }
    const g = gatilhos.length ? `\n[gatilhos] ${AVISO_GATILHOS}\n- ${gatilhos.join('\n- ')}` : '';
    return typeof r === 'string' ? `${r}${g}\n[mesa] ${resumo}` : { resultado: r, ...(gatilhos.length ? { gatilhos } : {}), mesa: resumo };
  };
  const jogada = <T>(fn: (m: Mesa, ator: Ator) => T, opc: { exigeJogo?: boolean } = {}) =>
    api.mutar((m, revisao) => {
      if (opc.exigeJogo !== false) L.exigirPartidaEmJogo(m.estado);
      const ator = L.criarAtor(m.estado, vaga);
      const antes = observar(m);
      const r = fn(m, ator);
      return comResumo(r, L.resumoMesa(m, ator.ji, revisao), gatilhosDesde(m, antes, ator.ji));
    });

  // Leitura: mesma checagem, sem gravar nada.
  async function leitura<T>(fn: (m: Mesa, ji: number, revisao: number) => T): Promise<T> {
    const { estado, cartas, revisao } = await api.ler();
    if (!estado) throw new ErroJogo('A partida ainda não foi criada na mesa. Peça para a pessoa tocar em "Criar partida online" na Mesa Commander.');
    return fn({ estado, cartas }, L.indiceDaIA(estado, vaga), revisao);
  }

  const uid = z.string().min(1).describe('uid da carta, como aparece em ver_mesa');
  const quem = z.string().min(1).max(60).describe('"eu"; "oponente" (só quando há um oponente); ou, na mesa de 3 ou 4, a vaga ("j1" a "j4") ou o nome do jogador');

  /* ----- Leitura ----- */
  ferramenta('ver_mesa', 'Ver a mesa',
    'Mostra a mesa como o seu jogador a vê: vida, veneno e dano de comandante de todos, campo, cemitério, exílio, zona de comando e pilha, além da sua mão, de quem é a vez e a etapa do turno. LEIA desdeSuaUltimaJogada antes de agir: é o histórico, em ordem, de tudo o que os outros fizeram desde a sua última jogada. Em combate, o campo combate mostra os atacantes e quem bloqueia cada um. O campo pendente diz o que falta fazer e gatilhosNaMesa lista as habilidades desencadeadas das cartas em campo (de todos). Na mesa de 3 ou 4, "oponentes" é uma lista na ordem dos turnos. Dos oponentes só aparecem as quantidades de cartas na mão e no grimório. Use no começo e sempre que o oponente puder ter mexido em algo.',
    {
      com_texto: z.boolean().optional().describe('true para incluir o texto das cartas (gasta mais). Por padrão vem só nome, custo, tipo e força/resistência.'),
      desde: z.number().int().optional().describe('Número da última revisão que você viu (vem em "revisão" no [mesa] de cada jogada e em ver_mesa). Se nada mudou desde então, a resposta é curtíssima.')
    },
    { leitura: true },
    ({ com_texto, desde }) => leitura((m, ji, revisao) =>
      desde === revisao ? { igual: true, revisao, aviso: 'Nada mudou na mesa desde essa revisão.' } : { segredo: SEGREDO, revisao, ...L.visaoParaIA(m, ji, !!com_texto), gatilhosNaMesa: listarGatilhos(m) }));

  ferramenta('ver_historico', 'Ver o histórico da partida',
    'Lê o histórico (log) da mesa em ordem cronológica: jogadas dos dois, vida, compras, turnos e recados. Use quando tiver dúvida sobre o que já aconteceu.',
    { quantidade: z.number().int().min(1).max(200).default(40).describe('Quantos eventos mais recentes (padrão 40, máximo 200).') },
    { leitura: true },
    ({ quantidade }) => leitura(m => L.verHistorico(m, quantidade ?? 40)));

  ferramenta('ajuda', 'O que dá para fazer na mesa',
    'Lista tudo o que você pode fazer com as ferramentas e o que só a pessoa faz na mesa (como o botão Desfazer). Consulte quando estiver em dúvida se algo é possível.',
    {}, { leitura: true }, async () => AJUDA);

  ferramenta('ver_minha_mao', 'Ver a minha mão',
    'Mostra as cartas da sua mão com custo, tipo, força/resistência e o texto completo de cada uma. A mão é secreta: ninguém mais a vê e você não deve citar os nomes no chat.',
    {}, { leitura: true },
    () => leitura((m, ji) => ({ segredo: SEGREDO, mao: m.estado.jogadores[ji].zonas.mao.map(x => L.cartaParaIA(m, m.estado.jogadores[ji], x, true)) })));

  ferramenta('ler_carta', 'Ler uma carta',
    'Lê o texto completo (oracle) de uma carta pelo uid: as suas, ou as cartas públicas do oponente (campo, comando, cemitério, exílio, pilha).',
    { uid }, { leitura: true },
    ({ uid }) => leitura((m, ji) => L.lerCarta(m, ji, uid)));

  ferramenta('buscar_no_grimorio', 'Buscar no meu grimório',
    'Procura cartas no SEU grimório pelo nome ou tipo (texto vazio lista tudo). Use só quando um efeito mandar procurar; depois leve a carta escolhida com mover_carta e embaralhe se o efeito pedir.',
    { texto: z.string().describe('Parte do nome ou do tipo. Vazio lista tudo.') }, { leitura: true },
    ({ texto }) => leitura((m, ji) => ({ segredo: SEGREDO, ...L.buscarNoGrimorio(m, ji, texto) })));

  ferramenta('olhar_topo', 'Olhar o topo do grimório',
    'Olha as N cartas do topo do SEU grimório, quando um efeito permitir (vidência, olhar o topo).',
    { quantidade: z.number().int().min(1).max(20) }, { leitura: true },
    ({ quantidade }) => leitura((m, ji) => ({ segredo: SEGREDO, cartas: L.olharTopo(m, ji, quantidade) })));

  /* ----- Jogadas ----- */
  ferramenta('comprar', 'Comprar cartas',
    'Compra cartas do topo do seu grimório para a sua mão e mostra quais vieram. O que veio é secreto: diga no chat só quantas comprou.',
    {
      quantidade: z.number().int().min(1).max(20).default(1).describe('Quantas cartas comprar (padrão 1).'),
      efeito: z.boolean().default(false).describe('true quando a compra vem de um efeito de carta (e não da etapa de compra). No 1x1, quem começa não compra no turno 1: sem efeito=true a mesa recusa.')
    }, {},
    ({ quantidade, efeito }) => jogada((m, a) => ({ segredo: SEGREDO, ...L.comprar(m, a, quantidade ?? 1, efeito ?? false) })));

  ferramenta('revelar_ate', 'Revelar o grimório até achar um tipo',
    '"Revele até revelar X" (Jhoira, Nissa, Jace −3...): revela do topo do grimório até achar `quantidade` do tipo, sem passar pela mão (não use comprar). destino_achadas/destino_resto já movem as cartas (resto no fundo: ordem aleatória); sem eles ficam no topo.',
    {
      tipo: z.string().min(1).max(30).describe('Tipo na linha de tipo da carta: "Creature", "Land", "Artifact", "Legendary"... ou "nonland" / "não terreno" (negação). Português também vale.'),
      quantidade: z.number().int().min(1).max(10).default(1).describe('Quantas cartas do tipo procurar (padrão 1).'),
      destino_achadas: z.enum(['mao', 'campo', 'cemiterio', 'exilio', 'topo', 'fundo']).optional(),
      destino_resto: z.enum(['fundo', 'cemiterio', 'exilio', 'mao']).optional()
    }, {},
    ({ tipo, quantidade, destino_achadas, destino_resto }) => jogada((m, a) => L.revelarAte(m, a, tipo, quantidade ?? 1, destino_achadas, destino_resto)));

  ferramenta('triturar', 'Triturar cartas (mill)',
    '"Mill X cartas": manda as X cartas do topo do seu grimório para o cemitério (ou o exílio) e mostra quais foram. Não passa pela mão.',
    { quantidade: z.number().int().min(1).max(50), destino: z.enum(['cemiterio', 'exilio']).default('cemiterio') }, {},
    ({ quantidade, destino }) => jogada((m, a) => L.triturar(m, a, quantidade, destino ?? 'cemiterio')));

  ferramenta('revelar_topo', 'Revelar as cartas do topo',
    '"Revele as X cartas do topo" (ex.: revele 5 e coloque 2 na mão): revela X cartas do topo do grimório (todos veem, vai ao histórico). Para já escolher: escolhidas = uids entre as reveladas (vão para destino_escolhidas, padrão mão) e destino_resto para as demais (fundo = ordem aleatória). Sem escolhidas, só revela (as cartas ficam no topo): depois leve cada uma com mover_carta. Para olhar sem revelar, use olhar_topo.',
    {
      quantidade: z.number().int().min(1).max(30),
      escolhidas: z.array(uid).max(30).optional().describe('uids das reveladas que você pega. Só vale se você já souber quais (normalmente a 1ª chamada só revela; depois use mover_carta).'),
      destino_escolhidas: z.enum(['mao', 'campo', 'cemiterio', 'exilio', 'topo', 'fundo']).default('mao'),
      destino_resto: z.enum(['fundo', 'cemiterio', 'exilio', 'mao', 'topo']).optional()
    }, {},
    ({ quantidade, escolhidas, destino_escolhidas, destino_resto }) => jogada((m, a) => L.revelarTopo(m, a, quantidade, escolhidas ?? [], destino_escolhidas ?? 'mao', destino_resto)));

  ferramenta('jogar_carta', 'Jogar uma carta',
    'Joga uma carta da mão, do comando, do cemitério (flashback) ou do exílio (foretell...) para o campo, a pilha (com alvo opcional) ou o cemitério. Vale também para o cemitério/exílio de outro jogador, quando um efeito deixar jogar as cartas dele: você controla, o dono não muda. Outras zonas: mover_carta. Pague o custo virando terrenos. Planeswalker entra com a lealdade inicial automaticamente: NÃO some a lealdade inicial com marcadores (só as habilidades de lealdade depois).',
    {
      uid,
      destino: z.enum(['campo', 'pilha', 'cemiterio']).describe('campo: permanentes; pilha: mágicas que esperam resolver; cemiterio: mágica já resolvida ou descarte.'),
      alvo: z.string().optional().describe('Alvo da mágica: o uid de uma carta ou um texto livre (ex.: "o jogador", "toda criatura"). Só vale para a pilha.'),
      entra_virada: z.boolean().optional().describe('true se a permanente entra no campo virada (terrenos "entra virado", Treasure Cove...). Só vale para o campo.')
    }, {},
    ({ uid, destino, alvo, entra_virada }) => jogada((m, a) => L.jogarCarta(m, a, uid, destino, alvo, entra_virada ?? false)));

  ferramenta('mover_carta', 'Mover uma carta entre zonas',
    'Move uma carta pelo uid. Suas: de qualquer zona a qualquer destino (comando só para o comandante). De outro jogador: do campo, da pilha, do cemitério ou do exílio, quando um efeito mandar (para pôr no SEU campo, use enviar_para_mesa). A carta sempre vai às zonas do DONO, mesmo se você a controla (Control Magic). \"topo\"/\"fundo\" = grimório do dono.',
    { uid, destino: z.enum(['campo', 'mao', 'cemiterio', 'exilio', 'topo', 'fundo', 'comando', 'pilha']) }, {},
    ({ uid, destino }) => jogada((m, a) => L.moverCarta(m, a, uid, destino)));

  ferramenta('virar', 'Virar cartas',
    'Vira (para pagar mana, atacar ou ativar habilidades) uma ou mais permanentes que estão no campo.',
    { uids: z.array(uid).min(1).max(30).describe('Lista de uids a virar.') }, {},
    ({ uids }) => jogada((m, a) => L.virar(m, a, uids, true)));

  ferramenta('desvirar', 'Desvirar cartas',
    'Desvira permanentes do campo. Sem uids, desvira todas as suas (etapa de desvirar da sua vez).',
    { uids: z.array(uid).max(30).optional().describe('Lista de uids a desvirar. Vazio ou ausente: todas as suas.') }, {},
    ({ uids }) => jogada((m, a) => (uids && uids.length ? L.virar(m, a, uids, false) : L.desvirarTudo(m, a))));

  ferramenta('atacar', 'Declarar atacantes',
    'Declara atacantes na sua vez: marca as permanentes como atacando (a pessoa vê "atacando" na carta) e as vira, a menos que virar seja false (vigilância). Leva o turno à etapa de combate. Depois leia o campo combate de ver_mesa para saber quem a pessoa escolheu para bloquear cada atacante, sem perguntar no chat. Na mesa de 3 ou 4, diga em "quem" o jogador atacado; para dividir o ataque, chame uma vez por jogador. O dano se resolve com resolver_combate.',
    { uids: z.array(uid).min(1).max(30).describe('Permanentes suas que atacam.'), virar: z.boolean().default(true).describe('false para atacar sem virar (vigilância).'), quem: quem.optional() }, {},
    ({ uids, virar, quem }) => jogada((m, a) => L.atacar(m, a, uids, virar ?? true, quem)));

  ferramenta('bloquear', 'Declarar bloqueio',
    'Diz qual atacante da pessoa uma permanente sua bloqueia (aparece "bloqueia X" na carta). Vários bloqueadores podem bloquear o mesmo atacante. Sem atacante_uid, a permanente deixa de bloquear. Veja os atacantes em ver_mesa, campo combate.',
    { bloqueador_uid: uid.describe('Permanente sua que bloqueia.'), atacante_uid: z.string().min(1).optional().describe('uid do atacante bloqueado. Omita para não bloquear.') }, {},
    ({ bloqueador_uid, atacante_uid }) => jogada((m, a) => L.bloquear(m, a, bloqueador_uid, atacante_uid)));

  ferramenta('resolver_combate', 'Resolver o combate (dano, mortes, vida)',
    'Resolve de uma vez o combate declarado (atacantes e bloqueios do campo combate), do ataque seu ou da pessoa: dano simultâneo com primeiro golpe e golpe duplo (dois passos), atropelar, toque mortífero, vínculo com a vida, indestrutível, dano em jogador (e dano de comandante, que soma nos 21), mortes indo ao cemitério, e limpa o combate. Usa o P/R que a mesa mostra: ANTES ponha em definir_pt/marcadores os efeitos contínuos que a mesa não conhece (anthem, Bello...). As palavras-chave são lidas do texto das cartas; para as dadas por equipamento ou efeito use habilidades. Devolve o que aconteceu, as mortes e os gatilhos de dano/morte para você resolver. NÃO use ajustar_vida nem dano_comandante para o mesmo dano. Vários bloqueadores recebem o dano na ordem em que aparecem no combate.',
    { habilidades: z.array(z.object({
        uid,
        tem: z.array(z.enum(HABILIDADES)).optional().describe('habilidades que a criatura tem agora e o texto não mostra'),
        nao_tem: z.array(z.enum(HABILIDADES)).optional().describe('habilidades que o texto mostra mas ela perdeu')
      })).max(30).optional().describe('Ajustes por criatura (equipamento, "ganha atropelar até o fim do turno", etc.).') }, {},
    ({ habilidades }) => jogada((m, a) => resolverCombate(m, a, habilidades ?? [])));

  ferramenta('ajustar_vida', 'Ajustar vida',
    'Muda a vida de um jogador. delta negativo tira, positivo soma. Para dano de combate causado pelo comandante, use dano_comandante.',
    { jogador: quem, delta: z.number().int(), motivo: z.string().max(120).optional() }, {},
    ({ jogador, delta, motivo }) => jogada((m, a) => L.ajustarVida(m, a, jogador, delta, motivo)));

  ferramenta('ajustar_veneno', 'Ajustar marcadores de veneno',
    'Muda os marcadores de veneno de um jogador (10 é derrota).',
    { jogador: quem, delta: z.number().int() }, {},
    ({ jogador, delta }) => jogada((m, a) => L.ajustarVeneno(m, a, jogador, delta)));

  ferramenta('status', 'Radiação, Anel, bênção da cidade e monarca',
    '"radiacao" e "anel" (tentações, 0 a 4) usam delta; "bencao_cidade" e "monarca" (só um) usam ativo true/false. A mesa só registra: aplique os efeitos com as outras ferramentas.',
    {
      jogador: quem, status: z.enum(L.STATUS),
      delta: z.number().int().optional().describe('Para radiacao e anel: quanto somar (negativo tira).'),
      ativo: z.boolean().optional().describe('Para bencao_cidade e monarca: ligar ou desligar.')
    }, {},
    ({ jogador, status, delta, ativo }) => jogada((m, a) => L.ajustarStatus(m, a, jogador, status, delta, ativo)));

  ferramenta('dano_comandante', 'Registrar dano de comandante',
    'Dano de combate de comandante: soma no dano de comandante de quem recebe (21 é derrota) e tira a mesma vida. Não repita com ajustar_vida.',
    { comandante_uid: uid.describe('uid do comandante que causou o dano'), quem_recebe: quem, quantidade: z.number().int().min(1).max(999) }, {},
    ({ comandante_uid, quem_recebe, quantidade }) => jogada((m, a) => L.danoComandante(m, a, comandante_uid, quem_recebe, quantidade)));

  ferramenta('marcadores', 'Marcadores em uma carta',
    'Põe (delta positivo) ou tira (negativo) marcadores numa permanente do campo, como +1/+1, Lealdade ou Carga. A lealdade inicial do planeswalker já vem sozinha ao entrar em campo: use \"Lealdade\" só para as habilidades dele (+1, −3...).',
    { uid, tipo: z.string().min(1).max(20).describe('Ex.: "+1/+1", "Lealdade", "Carga", "Outro" ou o nome do marcador.'), delta: z.number().int() }, {},
    ({ uid, tipo, delta }) => jogada((m, a) => L.marcadores(m, a, uid, tipo, delta)));

  ferramenta('criar_ficha', 'Criar fichas',
    'Cria fichas no seu campo. Use o nome oficial em inglês ("Treasure", "Food", "Soldier"...): a ficha real é buscada no Scryfall (tipo, texto, imagem). poder_resistencia e cor só para criaturas que variam.',
    {
      nome: z.string().min(1).max(40).describe('Nome oficial da ficha, ex.: "Treasure", "Food", "Clue", "Soldier", "Goblin".'),
      poder_resistencia: z.string().max(10).default('').describe('Ex.: "1/1". Vazio se a ficha não for criatura (ou para aceitar a versão padrão).'),
      cor: z.enum(['W', 'U', 'B', 'R', 'G', 'M', 'C']).optional().describe('W branca, U azul, B preta, R vermelha, G verde, M multicolorida, C incolor. Omita para usar a cor da ficha real.'),
      quantidade: z.number().int().min(1).max(50).default(1)
    }, {},
    async ({ nome, poder_resistencia, cor, quantidade }) => {
      const pt = (poder_resistencia ?? '').replace(/\s/g, '');
      const dados = await buscarFicha(nome, pt, cor ?? '');
      return jogada((m, a) => L.criarFicha(m, a, nome, pt, cor ?? '', quantidade ?? 1, dados));
    });

  ferramenta('revelar_carta', 'Revelar carta da mão',
    'Mostra ao oponente uma carta da sua mão (revelar=false esconde). Volta a ser oculta ao mudar de zona.',
    { uid, revelar: z.boolean().default(true) }, {},
    ({ uid, revelar }) => jogada((m, a) => L.revelarCarta(m, a, uid, revelar ?? true)));

  ferramenta('enviar_para_mesa', 'Roubar, reanimar ou passar carta para uma mesa',
    'Põe na sua mesa (para="eu") ou na de outro jogador uma permanente do campo (Control Magic, Donate) ou uma carta do cemitério ou exílio de qualquer jogador (Reanimate), numa chamada só. Só o controle muda: a carta continua sendo do dono e, ao sair do campo, vai às zonas dele. Marcadores e anexos vão junto.',
    { uid, para: quem }, {},
    ({ uid, para }) => jogada((m, a) => L.enviarParaMesa(m, a, uid, para)));

  ferramenta('anexar', 'Anexar equipamento ou aura',
    'Anexa uma permanente sua (equipamento, aura) a outra do campo, de qualquer jogador. Sem alvo_uid, desanexa. A anexação se desfaz quando uma das duas sai do campo.',
    { uid, alvo_uid: z.string().min(1).optional().describe('uid da permanente que recebe o anexo. Omita para desanexar.') }, {},
    ({ uid, alvo_uid }) => jogada((m, a) => L.anexar(m, a, uid, alvo_uid)));

  ferramenta('transformar', 'Transformar carta de duas faces',
    'Vira uma carta ou ficha sua de duas faces (Incubator // Phyrexian...), no campo, para a outra face.',
    { uid }, {},
    ({ uid }) => jogada((m, a) => L.transformar(m, a, uid)));

  ferramenta('embaralhar', 'Embaralhar o grimório',
    'Embaralha o seu grimório (por exemplo, depois de buscar uma carta).',
    {}, {},
    () => jogada((m, a) => L.embaralharGrimorio(m, a)));

  ferramenta('mulligan', 'Fazer mulligan',
    'Devolve a sua mão ao grimório, embaralha e compra 7 de novo. O resultado diz quantas cartas mandar ao fundo (mover_carta, destino "fundo"): o primeiro mulligan é grátis, menos no Standard 1x1. Depois, ficar_com_a_mao.',
    {}, {},
    () => jogada((m, a) => ({ segredo: SEGREDO, ...L.mulligan(m, a) })));

  ferramenta('ficar_com_a_mao', 'Ficar com a mão (fim do mulligan)',
    'Diz que você ficou com a mão atual. A mesa mostra à pessoa se você já decidiu; ver_mesa mostra se ela já decidiu (decisaoDaMao). Comece a jogar só quando todos tiverem decidido.',
    {}, {},
    () => jogada((m, a) => L.ficarComAMao(m, a)));

  ferramenta('resolver_pilha', 'Resolver a pilha',
    'Resolve uma mágica da pilha (a do topo, se não disser o uid): permanentes vão ao campo e instantâneas/feitiços ao cemitério do dono. destino força outra zona (ex.: exilio). Vale para mágicas de qualquer jogador.',
    { uid: z.string().min(1).optional().describe('uid da mágica na pilha. Omita para resolver a do topo (a última).'),
      destino: z.enum(['campo', 'cemiterio', 'exilio', 'mao']).optional() }, {},
    ({ uid, destino }) => jogada((m, a) => L.resolverPilha(m, a, uid, destino)));

  ferramenta('anotar', 'Anotar numa carta',
    'Põe uma nota curta, em destaque, numa permanente do campo (de qualquer jogador): escolhas feitas ao entrar ("Mardu", "Elfo", "nome escolhido: ..."). Texto vazio apaga.',
    { uid, texto: z.string().max(120) }, {},
    ({ uid, texto }) => jogada((m, a) => L.anotar(m, a, uid, texto)));

  ferramenta('definir_pt', 'Definir força/resistência',
    'Ajusta o P/R de uma permanente do campo: base substitui o impresso (ficha X/X, "*/*") e modificador ("+2/+2") soma por cima, junto com os marcadores +1/+1. O P/R mostrado = base + marcadores + modificador. Texto vazio apaga.',
    { uid, base: z.string().max(10).optional().describe('Ex.: "3/3".'), modificador: z.string().max(10).optional().describe('Ex.: "+2/+2" ou "-1/-1".') }, {},
    ({ uid, base, modificador }) => jogada((m, a) => L.definirPT(m, a, uid, base, modificador)));

  /* ----- Turno ----- */
  ferramenta('passar_fase', 'Passar para a próxima etapa do turno',
    'Avança a etapa do turno mostrada na mesa (desvirar, manutenção, compra, fase principal 1, combate, fase principal 2, final do turno). Opcionalmente salta direto para uma etapa. A mesa não obriga a ordem; serve para a pessoa acompanhar onde você está.',
    { para: z.enum(['desvirar', 'manutencao', 'compra', 'principal1', 'combate', 'principal2', 'fim']).optional().describe('Etapa de destino. Ausente: a próxima.') }, {},
    ({ para }) => jogada((m, a) => L.passarFase(m, a, para)));

  ferramenta('passar_vez', 'Passar a vez',
    'Termina o seu turno e passa a vez para o próximo jogador (que começa na etapa de desvirar). Só funciona na sua vez. Antes, descarte até ficar com 7 cartas na mão.',
    {}, {},
    () => jogada((m, a) => L.passarVez(m, a)));

  ferramenta('passar_prioridade', 'Passar a prioridade (fim do turno do oponente)',
    'Quando a pessoa passa a vez, a mesa espera você responder no fim do turno dela (ver_mesa mostra "prioridade"). Jogue o que quiser e chame esta ferramenta para a vez passar de verdade (se outro jogador também puder responder, é a vez dele).',
    {}, {},
    () => jogada((m, a) => L.passarPrioridade(m, a)));

  ferramenta('iniciar_votacao', 'Abrir uma votação (will of the council, secret council)',
    'Abre uma votação para todos os jogadores no jogo, quando uma carta que VOCÊ controla manda votar ("Will of the council", "Council\'s dilemma", "Secret council"). Pública (secreta=false): cada um vota na ordem dos turnos, começando por você, e todos veem os votos. Secreta: cada um vota quando quiser e os votos só aparecem quando o último votar. Para votar em jogadores ou permanentes, ponha os nomes como opções. votos_extras: jogadores com votos a mais (ex.: Brago\'s Representative). Depois, vote você com votar.',
    { titulo: z.string().min(1).max(80).describe('A carta ou o efeito, ex.: "Galadriel, Elven-Queen"'),
      opcoes: z.array(z.string().min(1).max(60)).min(2).max(12).describe('Ex.: ["fellowship", "temptation"]'),
      secreta: z.boolean().optional().describe('true para "secretly vote" (padrão: pública)'),
      votos_extras: z.array(z.object({ quem, quantidade: z.number().int().min(1).max(10) })).max(4).optional() }, {},
    ({ titulo, opcoes, secreta, votos_extras }) => jogada((m, a) => L.iniciarVotacao(m, a, titulo, opcoes, secreta ?? false, votos_extras ?? [])));

  ferramenta('votar', 'Votar na votação aberta',
    'Dá UM voto seu na votação aberta (ver_mesa, campo votacao). Na pública, só quando for a sua vez (o [pendente] avisa). opcao: o texto de uma das opções ou o número dela (1, 2...). Com votos a mais, chame de novo. Na secreta, não conte no chat em que votou antes do resultado.',
    { opcao: z.string().min(1).max(60) }, {},
    ({ opcao }) => jogada((m, a) => L.votar(m, a, opcao)));

  ferramenta('mensagem', 'Escrever no painel da mesa',
    'Escreve um texto curto (até 500 caracteres) no painel da mesa, que a pessoa lê na hora: o que você vai fazer, uma pergunta de bloqueio, um comentário. Não substitui a conversa no chat.',
    { texto: z.string().min(1).max(500) }, {},
    ({ texto }) => jogada((m, a) => L.mensagem(m, a, texto), { exigeJogo: false }));

  ferramenta('desfazer', 'Desfazer jogadas (minhas e da pessoa)',
    'Volta a mesa para antes de um passo. Sem parâmetros volta 1 passo (um executar_acoes inteiro conta como um; cada ação da pessoa na mesa também). Com passos volta N. Com ate, volta até ANTES da linha mais recente do histórico que contém esse texto (copie um trecho de uma linha de desdeSuaUltimaJogada): é assim que você responde a um lance da pessoa que já passou. A resposta lista o que saiu; confira. Avise a pessoa no chat ANTES de desfazer. Guarda os últimos 40 passos. O histórico e os recados não voltam.',
    { passos: z.number().int().min(1).max(40).optional().describe('quantos passos voltar (padrão 1)'),
      ate: z.string().min(2).max(120).optional().describe('trecho de uma linha do histórico: volta até antes dela') }, {},
    ({ passos, ate }) => api.desfazer({ passos, ate }));

  /* ----- Várias jogadas de uma vez ----- */
  // Cada ação usa os mesmos parâmetros da ferramenta de mesmo nome. Tudo ou nada: se uma falhar, nenhuma é aplicada.
  const pt = (s?: string) => (s ?? '').replace(/\s/g, '');
  const ACOES: Record<string, { forma: z.ZodTypeAny; roda: (m: Mesa, a: Ator, x: any, ficha?: Ficha | null) => unknown }> = {
    comprar: { forma: z.object({ quantidade: z.number().int().min(1).max(20).optional(), efeito: z.boolean().optional() }), roda: (m, a, x) => L.comprar(m, a, x.quantidade ?? 1, x.efeito ?? false) },
    jogar_carta: { forma: z.object({ uid, destino: z.enum(['campo', 'pilha', 'cemiterio']), alvo: z.string().optional(), entra_virada: z.boolean().optional() }), roda: (m, a, x) => L.jogarCarta(m, a, x.uid, x.destino, x.alvo, x.entra_virada ?? false) },
    mover_carta: { forma: z.object({ uid, destino: z.enum(['campo', 'mao', 'cemiterio', 'exilio', 'topo', 'fundo', 'comando', 'pilha']) }), roda: (m, a, x) => L.moverCarta(m, a, x.uid, x.destino) },
    virar: { forma: z.object({ uids: z.array(uid).min(1).max(30) }), roda: (m, a, x) => L.virar(m, a, x.uids, true) },
    desvirar: { forma: z.object({ uids: z.array(uid).max(30).optional() }), roda: (m, a, x) => (x.uids?.length ? L.virar(m, a, x.uids, false) : L.desvirarTudo(m, a)) },
    atacar: { forma: z.object({ uids: z.array(uid).min(1).max(30), virar: z.boolean().optional(), quem: quem.optional() }), roda: (m, a, x) => L.atacar(m, a, x.uids, x.virar ?? true, x.quem) },
    resolver_combate: { forma: z.object({ habilidades: z.array(z.object({ uid, tem: z.array(z.enum(HABILIDADES)).optional(), nao_tem: z.array(z.enum(HABILIDADES)).optional() })).max(30).optional() }), roda: (m, a, x) => resolverCombate(m, a, x.habilidades ?? []) },
    bloquear: { forma: z.object({ bloqueador_uid: uid, atacante_uid: z.string().min(1).optional() }), roda: (m, a, x) => L.bloquear(m, a, x.bloqueador_uid, x.atacante_uid) },
    ajustar_vida: { forma: z.object({ jogador: quem, delta: z.number().int(), motivo: z.string().max(120).optional() }), roda: (m, a, x) => L.ajustarVida(m, a, x.jogador, x.delta, x.motivo) },
    ajustar_veneno: { forma: z.object({ jogador: quem, delta: z.number().int() }), roda: (m, a, x) => L.ajustarVeneno(m, a, x.jogador, x.delta) },
    dano_comandante: { forma: z.object({ comandante_uid: uid, quem_recebe: quem, quantidade: z.number().int().min(1).max(999) }), roda: (m, a, x) => L.danoComandante(m, a, x.comandante_uid, x.quem_recebe, x.quantidade) },
    marcadores: { forma: z.object({ uid, tipo: z.string().min(1).max(20), delta: z.number().int() }), roda: (m, a, x) => L.marcadores(m, a, x.uid, x.tipo, x.delta) },
    criar_ficha: { forma: z.object({ nome: z.string().min(1).max(40), poder_resistencia: z.string().max(10).optional(), cor: z.enum(['W', 'U', 'B', 'R', 'G', 'M', 'C']).optional(), quantidade: z.number().int().min(1).max(50).optional() }),
      roda: (m, a, x, ficha) => L.criarFicha(m, a, x.nome, pt(x.poder_resistencia), x.cor ?? '', x.quantidade ?? 1, ficha) },
    anexar: { forma: z.object({ uid, alvo_uid: z.string().min(1).optional() }), roda: (m, a, x) => L.anexar(m, a, x.uid, x.alvo_uid) },
    transformar: { forma: z.object({ uid }), roda: (m, a, x) => L.transformar(m, a, x.uid) },
    enviar_para_mesa: { forma: z.object({ uid, para: quem }), roda: (m, a, x) => L.enviarParaMesa(m, a, x.uid, x.para) },
    revelar_carta: { forma: z.object({ uid, revelar: z.boolean().optional() }), roda: (m, a, x) => L.revelarCarta(m, a, x.uid, x.revelar ?? true) },
    triturar: { forma: z.object({ quantidade: z.number().int().min(1).max(50), destino: z.enum(['cemiterio', 'exilio']).optional() }), roda: (m, a, x) => L.triturar(m, a, x.quantidade, x.destino ?? 'cemiterio') },
    revelar_topo: { forma: z.object({ quantidade: z.number().int().min(1).max(30), escolhidas: z.array(uid).max(30).optional(), destino_escolhidas: z.enum(['mao', 'campo', 'cemiterio', 'exilio', 'topo', 'fundo']).optional(), destino_resto: z.enum(['fundo', 'cemiterio', 'exilio', 'mao', 'topo']).optional() }),
      roda: (m, a, x) => L.revelarTopo(m, a, x.quantidade, x.escolhidas ?? [], x.destino_escolhidas ?? 'mao', x.destino_resto) },
    revelar_ate: { forma: z.object({ tipo: z.string().min(1).max(30), quantidade: z.number().int().min(1).max(10).optional(), destino_achadas: z.enum(['mao', 'campo', 'cemiterio', 'exilio', 'topo', 'fundo']).optional(), destino_resto: z.enum(['fundo', 'cemiterio', 'exilio', 'mao']).optional() }),
      roda: (m, a, x) => L.revelarAte(m, a, x.tipo, x.quantidade ?? 1, x.destino_achadas, x.destino_resto) },
    status: { forma: z.object({ jogador: quem, status: z.enum(L.STATUS), delta: z.number().int().optional(), ativo: z.boolean().optional() }), roda: (m, a, x) => L.ajustarStatus(m, a, x.jogador, x.status, x.delta, x.ativo) },
    resolver_pilha: { forma: z.object({ uid: z.string().min(1).optional(), destino: z.enum(['campo', 'cemiterio', 'exilio', 'mao']).optional() }), roda: (m, a, x) => L.resolverPilha(m, a, x.uid, x.destino) },
    anotar: { forma: z.object({ uid, texto: z.string().max(120) }), roda: (m, a, x) => L.anotar(m, a, x.uid, x.texto) },
    definir_pt: { forma: z.object({ uid, base: z.string().max(10).optional(), modificador: z.string().max(10).optional() }), roda: (m, a, x) => L.definirPT(m, a, x.uid, x.base, x.modificador) },
    ficar_com_a_mao: { forma: z.object({}), roda: (m, a) => L.ficarComAMao(m, a) },
    passar_prioridade: { forma: z.object({}), roda: (m, a) => L.passarPrioridade(m, a) },
    embaralhar: { forma: z.object({}), roda: (m, a) => L.embaralharGrimorio(m, a) },
    passar_fase: { forma: z.object({ para: z.enum(['desvirar', 'manutencao', 'compra', 'principal1', 'combate', 'principal2', 'fim']).optional() }), roda: (m, a, x) => L.passarFase(m, a, x.para) },
    iniciar_votacao: { forma: z.object({ titulo: z.string().min(1).max(80), opcoes: z.array(z.string().min(1).max(60)).min(2).max(12), secreta: z.boolean().optional(), votos_extras: z.array(z.object({ quem, quantidade: z.number().int().min(1).max(10) })).max(4).optional() }),
      roda: (m, a, x) => L.iniciarVotacao(m, a, x.titulo, x.opcoes, x.secreta ?? false, x.votos_extras ?? []) },
    votar: { forma: z.object({ opcao: z.string().min(1).max(60) }), roda: (m, a, x) => L.votar(m, a, x.opcao) },
    mensagem: { forma: z.object({ texto: z.string().min(1).max(500) }), roda: (m, a, x) => L.mensagem(m, a, x.texto) }
  };

  ferramenta('executar_acoes', 'Várias jogadas de uma vez',
    'Executa uma lista de jogadas em sequência, numa só chamada (muito mais barato que uma chamada por jogada). Cada item é {"ferramenta": "<nome>", ...parâmetros dessa ferramenta}. Ferramentas aceitas: ' + Object.keys(ACOES).join(', ') + '. Ex.: [{"ferramenta":"virar","uids":["a1","b2"]},{"ferramenta":"jogar_carta","uid":"c3","destino":"campo"}]. Tudo ou nada: se uma falhar, nenhuma é aplicada e a resposta diz qual foi. Não precisa de ver_mesa no meio: o resultado traz o resumo da mesa. Leituras (ver_mesa, buscar_no_grimorio...) e passar_vez ficam de fora.',
    { acoes: z.array(z.object({ ferramenta: z.enum(Object.keys(ACOES) as [string, ...string[]]) }).passthrough()).min(1).max(30) }, {},
    async ({ acoes }) => {
      const prontas = acoes.map((item, i) => {
        const { ferramenta: nome, ...resto } = item as { ferramenta: string } & Record<string, unknown>;
        const r = ACOES[nome].forma.safeParse(resto);
        if (!r.success) throw new ErroJogo(`Ação ${i + 1} (${nome}): parâmetros inválidos — ${r.error.issues.map(p => `${p.path.join('.') || 'item'}: ${p.message}`).join('; ')}. Nada foi aplicado.`);
        return { nome, x: r.data as any };
      });
      // fichas: a busca no Scryfall é assíncrona, então acontece antes de aplicar as jogadas
      const fichas = await Promise.all(prontas.map(p => p.nome === 'criar_ficha' ? buscarFicha(p.x.nome, pt(p.x.poder_resistencia), p.x.cor ?? '') : null));
      return api.mutar((m, revisao) => {
        if (prontas.some(p => p.nome !== 'mensagem')) L.exigirPartidaEmJogo(m.estado);
        const ator = L.criarAtor(m.estado, vaga);
        const antes = observar(m);
        const resultados = prontas.map((p, i) => {
          try { return ACOES[p.nome].roda(m, ator, p.x, fichas[i]); }
          catch (e) {
            if (e instanceof ErroJogo) throw new ErroJogo(`Ação ${i + 1} (${p.nome}) falhou: ${e.message} Nada foi aplicado.`);
            throw e;
          }
        });
        const oculto = prontas.some(p => p.nome === 'comprar') ? { segredo: SEGREDO } : {};
        const gat = [...new Set([...resultados.flatMap(r => (r && typeof r === 'object' && Array.isArray((r as any).gatilhos) ? (r as any).gatilhos : [])), ...gatilhosDesde(m, antes, ator.ji)])];
        return { ...oculto, resultados, ...(gat.length ? { gatilhos: gat, avisoGatilhos: AVISO_GATILHOS } : {}), mesa: L.resumoMesa(m, ator.ji, revisao) };
      });
    });

  return servidor;
}
