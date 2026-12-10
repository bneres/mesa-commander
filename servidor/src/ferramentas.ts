// Ferramentas MCP que o Claude usa para jogar na mesa.
// Cada ferramenta é uma jogada de logica.ts: o Durable Object aplica numa cópia do
// estado e só grava se a jogada for válida. Nomes e descrições ficam em português
// porque é isso que o Claude lê ao decidir qual ferramenta usar.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as L from './logica';
import { ErroJogo } from './logica';
import { buscarFicha } from './scryfall';
import type { Cartas, Estado, Mesa, Ator } from './tipos';

// O que as ferramentas precisam do Durable Object.
export interface ApiPartida {
  // Lê o estado atual (null se a mesa ainda não criou a partida).
  ler(): Promise<{ estado: Estado | null; cartas: Cartas; revisao: number }>;
  // Aplica uma jogada numa cópia do estado. Se fn lançar erro, nada é gravado.
  mutar<T>(fn: (m: Mesa) => T): Promise<T>;
}

const INSTRUCOES = `Você joga Magic: The Gathering (Commander 1x1, 40 de vida) contra uma pessoa, numa mesa virtual. Você controla o jogador marcado como Claude; a pessoa mexe nas próprias cartas na mesa dela, e vocês conversam pelo chat.

Como funciona: comece sempre com ver_mesa (e ver_minha_mao para ler o texto das suas cartas). A mesa NÃO aplica regras nem controla mana: você segue as regras oficiais, paga os custos virando terrenos com "virar" e acompanha a mana que tem. Cada ferramenta muda a mesa na hora e a pessoa vê tudo. Refira-se às cartas sempre pelo uid.

Jogadas: permanentes vão da mão para o campo com jogar_carta (destino "campo"). Mágicas que dão chance de resposta vão para a "pilha" com jogar_carta (destino "pilha", com alvo); quando resolverem, leve a carta ao campo ou ao cemitério com mover_carta. Para o seu comandante, use jogar_carta a partir da zona de comando (o imposto de +2 por conjuração já é contado). Revelar da mão: revelar_carta. Passar permanente a outro jogador: enviar_para_mesa. Radiação, Anel, bênção da cidade e monarca: status. Equipar e auras: anexar (a mesa mostra a carta junto da outra). Fichas: criar_ficha com o nome oficial em inglês (Treasure, Food, Clue, Soldier...): a ficha real é buscada no Scryfall e aparece na mesa com tipo, texto e imagem. Marcadores: marcadores. Vida: ajustar_vida; dano de combate de comandante: dano_comandante (não registre o mesmo dano nas duas).

O que é oculto: do oponente você só vê quantas cartas ele tem na mão e no grimório. Não olhe o seu grimório a não ser quando um efeito mandar (buscar_no_grimorio, olhar_topo).

A sua vez: desvirar, comprar 1 (quem começa não compra no turno 1), fase principal, combate, segunda fase principal, descarte até 7 e passar_vez. Use passar_fase para marcar a etapa do turno. No combate, declare os atacantes virando-os e pergunte à pessoa, no chat, como ela bloqueia; depois resolva o dano você mesmo. Na vez da pessoa, só aja quando ela falar com você (bloqueios, respostas).

Use "mensagem" para escrever uma frase curta no painel da mesa (o que está fazendo, uma pergunta). Fale em português do Brasil, jogue para ganhar e sem trapacear.`;

type Forma = z.ZodRawShape;

export function criarServidorMcp(api: ApiPartida): McpServer {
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
  const jogada = <T>(fn: (m: Mesa, ator: Ator) => T, opc: { exigeJogo?: boolean } = {}) =>
    api.mutar((m) => {
      if (opc.exigeJogo !== false) L.exigirPartidaEmJogo(m.estado);
      return fn(m, L.criarAtor(m.estado));
    });

  // Leitura: mesma checagem, sem gravar nada.
  async function leitura<T>(fn: (m: Mesa, ji: number) => T): Promise<T> {
    const { estado, cartas } = await api.ler();
    if (!estado) throw new ErroJogo('A partida ainda não foi criada na mesa. Peça para a pessoa tocar em "Criar partida online" na Mesa Commander.');
    return fn({ estado, cartas }, L.indiceDaIA(estado));
  }

  const uid = z.string().min(1).describe('uid da carta, como aparece em ver_mesa');
  const quem = z.enum(['eu', 'oponente']);

  /* ----- Leitura ----- */
  ferramenta('ver_mesa', 'Ver a mesa',
    'Mostra a mesa como o seu jogador a vê: vida, veneno e dano de comandante dos dois, campo, cemitério, exílio, zona de comando e pilha, além da sua mão, de quem é a vez, a etapa do turno e os últimos eventos. Do oponente só aparecem as quantidades de cartas na mão e no grimório. Use no começo e sempre que o oponente puder ter mexido em algo.',
    { com_texto: z.boolean().optional().describe('true para incluir o texto das cartas (gasta mais). Por padrão vem só nome, custo, tipo e força/resistência.') },
    { leitura: true },
    ({ com_texto }) => leitura((m, ji) => L.visaoParaIA(m, ji, !!com_texto)));

  ferramenta('ver_minha_mao', 'Ver a minha mão',
    'Mostra as cartas da sua mão com custo, tipo, força/resistência e o texto completo de cada uma. O oponente não vê a sua mão.',
    {}, { leitura: true },
    () => leitura((m, ji) => m.estado.jogadores[ji].zonas.mao.map(x => L.cartaParaIA(m, m.estado.jogadores[ji], x, true))));

  ferramenta('ler_carta', 'Ler uma carta',
    'Lê o texto completo (oracle) de uma carta pelo uid: as suas, ou as cartas públicas do oponente (campo, comando, cemitério, exílio, pilha).',
    { uid }, { leitura: true },
    ({ uid }) => leitura((m, ji) => L.lerCarta(m, ji, uid)));

  ferramenta('buscar_no_grimorio', 'Buscar no meu grimório',
    'Procura cartas no SEU grimório pelo nome ou tipo (texto vazio lista tudo). Use só quando um efeito mandar procurar; depois leve a carta escolhida com mover_carta e embaralhe se o efeito pedir.',
    { texto: z.string().describe('Parte do nome ou do tipo. Vazio lista tudo.') }, { leitura: true },
    ({ texto }) => leitura((m, ji) => L.buscarNoGrimorio(m, ji, texto)));

  ferramenta('olhar_topo', 'Olhar o topo do grimório',
    'Olha as N cartas do topo do SEU grimório, quando um efeito permitir (vidência, olhar o topo).',
    { quantidade: z.number().int().min(1).max(20) }, { leitura: true },
    ({ quantidade }) => leitura((m, ji) => L.olharTopo(m, ji, quantidade)));

  /* ----- Jogadas ----- */
  ferramenta('comprar', 'Comprar cartas',
    'Compra cartas do topo do seu grimório para a sua mão e mostra quais vieram.',
    {
      quantidade: z.number().int().min(1).max(20).default(1).describe('Quantas cartas comprar (padrão 1).'),
      efeito: z.boolean().default(false).describe('true quando a compra vem de um efeito de carta (e não da etapa de compra). Quem começa não compra no turno 1: sem efeito=true a mesa recusa.')
    }, {},
    ({ quantidade, efeito }) => jogada((m, a) => L.comprar(m, a, quantidade ?? 1, efeito ?? false)));

  ferramenta('revelar_ate', 'Revelar o grimório até achar um tipo',
    'Para efeitos "revele cartas do topo do seu grimório até revelar X" (Jhoira, Nissa, Jace −3, Borg Queen...). Revela de cima para baixo até achar `quantidade` cartas do tipo pedido, sem passar pela sua mão (não use comprar para isso). Com destino_achadas/destino_resto as cartas já são levadas aonde o efeito manda (resto no fundo vai em ordem aleatória); sem eles, ficam no topo e você as move com mover_carta. As cartas reveladas entram no histórico.',
    {
      tipo: z.string().min(1).max(30).describe('Tipo na linha de tipo da carta: "Creature", "Land", "Artifact", "Legendary"... ou "nonland" / "não terreno" (negação). Português também vale.'),
      quantidade: z.number().int().min(1).max(10).default(1).describe('Quantas cartas do tipo procurar (padrão 1).'),
      destino_achadas: z.enum(['mao', 'campo', 'cemiterio', 'exilio', 'topo', 'fundo']).optional(),
      destino_resto: z.enum(['fundo', 'cemiterio', 'exilio', 'mao']).optional()
    }, {},
    ({ tipo, quantidade, destino_achadas, destino_resto }) => jogada((m, a) => L.revelarAte(m, a, tipo, quantidade ?? 1, destino_achadas, destino_resto)));

  ferramenta('jogar_carta', 'Jogar uma carta',
    'Joga uma carta da sua mão, do comandante (zona de comando), do seu cemitério (flashback, retrace...) ou do seu exílio (foretell, "pode jogar do exílio"...) para o campo de batalha, para a pilha (mágicas que esperam resposta, com alvo opcional) ou direto para o cemitério. Cartas de outras zonas: mover_carta. Lembre de pagar o custo virando seus terrenos.',
    {
      uid,
      destino: z.enum(['campo', 'pilha', 'cemiterio']).describe('campo: permanentes; pilha: mágicas que esperam resolver; cemiterio: mágica já resolvida ou descarte.'),
      alvo: z.string().optional().describe('Alvo da mágica: o uid de uma carta ou um texto livre (ex.: "o jogador", "toda criatura"). Só vale para a pilha.')
    }, {},
    ({ uid, destino, alvo }) => jogada((m, a) => L.jogarCarta(m, a, uid, destino, alvo)));

  ferramenta('mover_carta', 'Mover uma carta entre zonas',
    'Move uma carta pelo uid. Suas cartas: de qualquer zona para qualquer destino (comando só para o seu comandante). Cartas do oponente: só as que estão no campo ou na pilha (destruir, exilar, devolver, anular); vão para as zonas do dono. "topo" e "fundo" são o topo e o fundo do grimório do dono.',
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

  ferramenta('ajustar_vida', 'Ajustar vida',
    'Muda a vida de você ou do oponente. delta negativo tira, positivo soma. Para dano de combate causado pelo comandante, use dano_comandante.',
    { jogador: quem, delta: z.number().int(), motivo: z.string().max(120).optional() }, {},
    ({ jogador, delta, motivo }) => jogada((m, a) => L.ajustarVida(m, a, jogador, delta, motivo)));

  ferramenta('ajustar_veneno', 'Ajustar marcadores de veneno',
    'Muda os marcadores de veneno de você ou do oponente (10 é derrota).',
    { jogador: quem, delta: z.number().int() }, {},
    ({ jogador, delta }) => jogada((m, a) => L.ajustarVeneno(m, a, jogador, delta)));

  ferramenta('status', 'Radiação, Anel, bênção da cidade e monarca',
    'Controla os status de jogo: "radiacao" (delta, marcadores de radiação), "anel" (delta, vezes que o Anel tentou o jogador; vai de 0 a 4), "bencao_cidade" (ativo true/false) e "monarca" (ativo true/false; só um jogador é monarca). A mesa não aplica os efeitos (comprar, perder vida, descartar...): faça-os com as outras ferramentas.',
    {
      jogador: quem, status: z.enum(L.STATUS),
      delta: z.number().int().optional().describe('Para radiacao e anel: quanto somar (negativo tira).'),
      ativo: z.boolean().optional().describe('Para bencao_cidade e monarca: ligar ou desligar.')
    }, {},
    ({ jogador, status, delta, ativo }) => jogada((m, a) => L.ajustarStatus(m, a, jogador, status, delta, ativo)));

  ferramenta('dano_comandante', 'Registrar dano de comandante',
    'Registra dano de combate causado por um comandante: soma no dano de comandante de quem recebe (21 do mesmo comandante é derrota) e tira a mesma quantidade de vida. Não use ajustar_vida para esse mesmo dano.',
    { comandante_uid: uid.describe('uid do comandante que causou o dano'), quem_recebe: quem, quantidade: z.number().int().min(1).max(999) }, {},
    ({ comandante_uid, quem_recebe, quantidade }) => jogada((m, a) => L.danoComandante(m, a, comandante_uid, quem_recebe, quantidade)));

  ferramenta('marcadores', 'Marcadores em uma carta',
    'Põe (delta positivo) ou tira (negativo) marcadores numa permanente do campo, como +1/+1, Lealdade ou Carga.',
    { uid, tipo: z.string().min(1).max(20).describe('Ex.: "+1/+1", "Lealdade", "Carga", "Outro" ou o nome do marcador.'), delta: z.number().int() }, {},
    ({ uid, tipo, delta }) => jogada((m, a) => L.marcadores(m, a, uid, tipo, delta)));

  ferramenta('criar_ficha', 'Criar fichas',
    'Cria fichas no seu campo de batalha. Use o nome oficial da ficha em inglês ("Treasure", "Food", "Clue", "Blood", "Soldier", "Zombie"...): o servidor busca a ficha real no Scryfall e ela fica com tipo, texto e imagem, para você e a pessoa saberem o que é. Informe poder_resistencia e cor só para fichas de criatura que variam (ex.: Soldier 1/1 branca). Se o Scryfall não tiver a ficha, ela é criada só com os dados informados.',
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
    'Mostra ao oponente uma carta da sua mão (efeitos de "revele", ou para provar o que você tem). revelar=false esconde de novo. A carta volta a ser oculta quando muda de zona.',
    { uid, revelar: z.boolean().default(true) }, {},
    ({ uid, revelar }) => jogada((m, a) => L.revelarCarta(m, a, uid, revelar ?? true)));

  ferramenta('enviar_para_mesa', 'Passar permanente para a mesa de outro jogador',
    'Passa uma permanente do campo para a mesa do oponente (para="oponente": Donate, dar uma ficha...) ou para a sua (para="eu": roubar com Control Magic). Marcadores, virada e anexos vão junto.',
    { uid, para: z.enum(['eu', 'oponente']) }, {},
    ({ uid, para }) => jogada((m, a) => L.enviarParaMesa(m, a, uid, para)));

  ferramenta('anexar', 'Anexar equipamento ou aura',
    'Anexa uma permanente sua no campo (equipamento, aura...) a outra permanente do campo, sua ou do oponente, para pagar o equipar ou conjurar uma aura. Sem alvo_uid, desanexa. A mesa mostra a carta anexada junto da outra; ao sair do campo, a anexação se desfaz (e uma aura sem alvo você leva ao cemitério).',
    { uid, alvo_uid: z.string().min(1).optional().describe('uid da permanente que recebe o anexo. Omita para desanexar.') }, {},
    ({ uid, alvo_uid }) => jogada((m, a) => L.anexar(m, a, uid, alvo_uid)));

  ferramenta('transformar', 'Transformar carta de duas faces',
    'Vira uma carta sua de duas faces, no campo, para a outra face.',
    { uid }, {},
    ({ uid }) => jogada((m, a) => L.transformar(m, a, uid)));

  ferramenta('embaralhar', 'Embaralhar o grimório',
    'Embaralha o seu grimório (por exemplo, depois de buscar uma carta).',
    {}, {},
    () => jogada((m, a) => L.embaralharGrimorio(m, a)));

  ferramenta('mulligan', 'Fazer mulligan',
    'Devolve a sua mão ao grimório, embaralha e compra 7 de novo. No Commander o primeiro mulligan é grátis; para os seguintes, mande uma carta para o fundo com mover_carta.',
    {}, {},
    () => jogada((m, a) => L.mulligan(m, a)));

  /* ----- Turno ----- */
  ferramenta('passar_fase', 'Passar para a próxima etapa do turno',
    'Avança a etapa do turno mostrada na mesa (desvirar, manutenção, compra, fase principal 1, combate, fase principal 2, final do turno). Opcionalmente salta direto para uma etapa. A mesa não obriga a ordem; serve para a pessoa acompanhar onde você está.',
    { para: z.enum(['desvirar', 'manutencao', 'compra', 'principal1', 'combate', 'principal2', 'fim']).optional().describe('Etapa de destino. Ausente: a próxima.') }, {},
    ({ para }) => jogada((m, a) => L.passarFase(m, a, para)));

  ferramenta('passar_vez', 'Passar a vez',
    'Termina o seu turno e passa a vez para o oponente. Só funciona na sua vez. Antes, descarte até ficar com 7 cartas na mão.',
    {}, {},
    () => jogada((m, a) => L.passarVez(m, a)));

  ferramenta('mensagem', 'Escrever no painel da mesa',
    'Escreve um texto curto (até 500 caracteres) no painel da mesa, que a pessoa lê na hora: o que você vai fazer, uma pergunta de bloqueio, um comentário. Não substitui a conversa no chat.',
    { texto: z.string().min(1).max(500) }, {},
    ({ texto }) => jogada((m, a) => L.mensagem(m, a, texto), { exigeJogo: false }));

  return servidor;
}
