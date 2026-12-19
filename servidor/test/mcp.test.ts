// Testes das ferramentas MCP, usando o cliente MCP oficial contra o Worker (workerd + Durable Object).
import { SELF } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { limparMemoriaFichas } from '../src/scryfall';
import { chamar, conectar, criarPartida, gravarEstado, lerEstado, BASE } from './ajuda';
import { estadoEmJogo, segredoDeExemplo } from './fixtures';

// Cada teste usa a sua própria partida (segredo diferente).
async function novaPartida(nome: string, estado = estadoEmJogo()) {
  const segredo = segredoDeExemplo(nome);
  await criarPartida(segredo, estado);
  return { segredo, cliente: await conectar(segredo) };
}
const estadoAtual = async (segredo: string) => (await lerEstado(segredo)).corpo;
const uidDaMao = (e: any, nome: string, cartas: Record<string, string>) =>
  e.jogadores[1].zonas.mao.find((x: any) => cartas[x.carta] === nome).uid as string;
const nomes: Record<string, string> = { 'c-floresta': 'Forest', 'c-pantano': 'Swamp', 'c-raio': 'Lightning Bolt', 'c-urso': 'Grizzly Bears', 'c-sol': 'Sol Ring', 'c-dupla': 'Delver of Secrets // Insectile Aberration' };

describe('protocolo MCP', () => {
  it('apresenta o servidor, as instrucoes em portugues e todas as ferramentas pedidas', async () => {
    const { cliente } = await novaPartida('protocolo');
    expect(cliente.getServerVersion()?.name).toBe('mesa-commander');
    expect(cliente.getInstructions()).toContain('Commander de 2 a 4 jogadores');
    const { tools } = await cliente.listTools();
    const lista = tools.map(t => t.name);
    for (const esperada of ['ver_mesa', 'ver_minha_mao', 'comprar', 'jogar_carta', 'mover_carta', 'virar', 'desvirar', 'ajustar_vida',
      'dano_comandante', 'marcadores', 'criar_ficha', 'anexar', 'revelar_carta', 'revelar_ate', 'executar_acoes', 'enviar_para_mesa', 'status', 'embaralhar', 'passar_fase', 'passar_vez', 'mensagem',
      'resolver_pilha', 'anotar', 'definir_pt', 'ficar_com_a_mao', 'passar_prioridade']) {
      expect(lista, esperada).toContain(esperada);
    }
    // toda ferramenta aparece na lista das instrucoes (qualquer IA que se conecte sabe o que pode fazer)
    for (const t of tools) expect(cliente.getInstructions(), t.name).toContain(t.name);
    // descricoes em portugues e consultas marcadas como somente leitura
    for (const t of tools) expect(t.description!.length, t.name).toBeGreaterThan(20);
    expect(tools.find(t => t.name === 'ver_mesa')!.description).toMatch(/mesa/i);
    expect(tools.find(t => t.name === 'ver_mesa')!.annotations?.readOnlyHint).toBe(true);
    expect(tools.find(t => t.name === 'comprar')!.annotations?.readOnlyHint).toBe(false);
  });

  it('GET e DELETE em /mcp nao abrem sessao (405)', async () => {
    const segredo = segredoDeExemplo('metodos');
    expect((await SELF.fetch(`${BASE}/mcp/${segredo}`)).status).toBe(405);
    expect((await SELF.fetch(`${BASE}/mcp/${segredo}`, { method: 'DELETE' })).status).toBe(405);
  });

  it('antes de a mesa criar a partida, as ferramentas explicam o que fazer', async () => {
    const cliente = await conectar(segredoDeExemplo('vazia'));
    const r = await chamar(cliente, 'ver_mesa');
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/Criar partida online/);
    const w = await chamar(cliente, 'comprar', { quantidade: 1 });
    expect(w.erro).toBe(true);
  });

  it('argumentos invalidos sao recusados sem mexer na mesa', async () => {
    const { segredo, cliente } = await novaPartida('args-ruins');
    const antes = (await estadoAtual(segredo)).revisao;
    let recusou = false;
    try { recusou = (await chamar(cliente, 'comprar', { quantidade: 999 })).erro; } catch { recusou = true; }
    expect(recusou).toBe(true);
    expect((await estadoAtual(segredo)).revisao).toBe(antes);
  });
});

describe('ver_mesa e ver_minha_mao', () => {
  it('mostra a mao do Claude e esconde a mao e o grimorio do adversario', async () => {
    const { segredo, cliente } = await novaPartida('visao');
    const e = (await estadoAtual(segredo)).estado;
    const r = await chamar(cliente, 'ver_mesa');
    expect(r.erro).toBe(false);
    expect(r.json.voce.nome).toBe('Claude');
    expect(r.json.voce.mao).toHaveLength(5);
    expect(r.json.oponente).toMatchObject({ nome: 'Bielan', cartasNaMao: 3, cartasNoGrimorio: 4 });
    // nenhum uid da mao nem do grimorio do adversario vaza, nem o grimorio do proprio Claude
    for (const x of [...e.jogadores[0].zonas.mao, ...e.jogadores[0].zonas.grimorio, ...e.jogadores[1].zonas.grimorio]) {
      expect(r.texto).not.toContain(x.uid);
    }
    expect(r.texto).not.toContain('Sol Ring'); // carta so na mao do adversario
    expect(r.json.ehSuaVez).toBe(false);
    expect(r.json.vezDe).toBe('Bielan');
  });

  it('ver_minha_mao traz o texto das cartas', async () => {
    const { cliente } = await novaPartida('minha-mao');
    const r = await chamar(cliente, 'ver_minha_mao');
    expect(r.json.segredo).toMatch(/oculta/);
    expect(r.json.mao).toHaveLength(5);
    expect(r.json.mao.find((c: any) => c.nome === 'Lightning Bolt')).toMatchObject({ custo: '{R}', tipo: 'Instant', texto: expect.stringContaining('3 damage') });
  });
});

describe('jogadas', () => {
  it('comprar, jogar terreno, virar e desvirar', async () => {
    const { segredo, cliente } = await novaPartida('basico');
    const c = await chamar(cliente, 'comprar', { quantidade: 2 });
    expect(c.json.compradas).toHaveLength(2);
    let e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.mao).toHaveLength(7);
    const floresta = uidDaMao(e, 'Forest', nomes);
    await chamar(cliente, 'jogar_carta', { uid: floresta, destino: 'campo' });
    await chamar(cliente, 'virar', { uids: [floresta] });
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo[0]).toMatchObject({ uid: floresta, virada: true });
    await chamar(cliente, 'desvirar', {});
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo[0].virada).toBe(false);
  });

  it('magica na pilha com alvo, depois resolve para o cemiterio', async () => {
    const { segredo, cliente } = await novaPartida('pilha');
    let e = (await estadoAtual(segredo)).estado;
    const raio = uidDaMao(e, 'Lightning Bolt', nomes);
    const r = await chamar(cliente, 'jogar_carta', { uid: raio, destino: 'pilha', alvo: 'o jogador Bielan' });
    expect(r.erro).toBe(false);
    e = (await estadoAtual(segredo)).estado;
    expect(e.pilha).toEqual([expect.objectContaining({ uid: raio, alvo: 'o jogador Bielan', dono: 1 })]);
    expect((await chamar(cliente, 'ver_mesa')).json.pilha[0]).toMatchObject({ nome: 'Lightning Bolt', alvo: 'o jogador Bielan' });
    await chamar(cliente, 'ajustar_vida', { jogador: 'oponente', delta: -3, motivo: 'Lightning Bolt' });
    await chamar(cliente, 'mover_carta', { uid: raio, destino: 'cemiterio' });
    e = (await estadoAtual(segredo)).estado;
    expect(e.pilha).toEqual([]);
    expect(e.jogadores[1].zonas.cemiterio.map((x: any) => x.uid)).toEqual([raio]);
    expect(e.jogadores[0].vida).toBe(37);
  });

  it('mover_carta entre zonas e carta do oponente no campo', async () => {
    const { segredo, cliente } = await novaPartida('mover');
    let e = (await estadoAtual(segredo)).estado;
    const urso = uidDaMao(e, 'Grizzly Bears', nomes);
    await chamar(cliente, 'mover_carta', { uid: urso, destino: 'exilio' });
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.exilio.map((x: any) => x.uid)).toEqual([urso]);
    // a mao do oponente continua intocavel
    const uidMaoOponente = e.jogadores[0].zonas.mao[0].uid;
    const r = await chamar(cliente, 'mover_carta', { uid: uidMaoOponente, destino: 'cemiterio' });
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/só pode mover as que estão no campo/);
  });

  it('vida, veneno, dano de comandante e derrota', async () => {
    const { segredo, cliente } = await novaPartida('vida');
    let e = (await estadoAtual(segredo)).estado;
    const cmd = e.jogadores[1].zonas.comando[0].uid;
    const r = await chamar(cliente, 'dano_comandante', { comandante_uid: cmd, quem_recebe: 'oponente', quantidade: 21 });
    expect(r.texto).toMatch(/derrotado \(21 de dano de comandante\)/);
    await chamar(cliente, 'ajustar_veneno', { jogador: 'oponente', delta: 2 });
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[0]).toMatchObject({ vida: 19, veneno: 2, danoCmd: { '1:c-dina': 21 } });
  });

  it('marcadores e fichas', async () => {
    const { segredo, cliente } = await novaPartida('fichas');
    limparMemoriaFichas();
    // Scryfall de mentira: só a busca de fichas é interceptada, o resto passa direto
    const original = globalThis.fetch;
    const tesouro = { name: 'Treasure', type_line: 'Token Artifact — Treasure', oracle_text: '{T}, Sacrifice: Add one mana of any color.', colors: [], image_uris: { normal: 'https://img/t.jpg', small: 'https://img/t-p.jpg' } };
    const espia = vi.spyOn(globalThis, 'fetch').mockImplementation(async (a: any, b?: any) =>
      String(a?.url ?? a).startsWith('https://api.scryfall.com/')
        ? new Response(JSON.stringify({ data: String(a).includes('Zombie') ? [] : [tesouro] }), { status: 200 })
        : original(a, b));
    const tes = await chamar(cliente, 'criar_ficha', { nome: 'Tesouro' });
    expect(tes.erro).toBe(false);
    expect(tes.texto).toContain('Treasure (Token Artifact — Treasure)');
    const lida = await chamar(cliente, 'ver_mesa', {});
    expect(lida.texto).toContain('Token Artifact — Treasure');
    // ficha que o Scryfall não tem: cria a simples e avisa
    const f = await chamar(cliente, 'criar_ficha', { nome: 'Zumbi', poder_resistencia: '2/2', cor: 'B', quantidade: 2 });
    espia.mockRestore();
    expect(f.erro).toBe(false);
    expect(f.texto).toContain('não achei essa ficha no Scryfall');
    let e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo).toHaveLength(3); // 1 tesouro + 2 zumbis
    expect(e.jogadores[1].zonas.campo[0].ficha).toMatchObject({ nome: 'Treasure', img: 'https://img/t.jpg' });
    const uid = e.jogadores[1].zonas.campo[1].uid;
    await chamar(cliente, 'marcadores', { uid, tipo: '+1/+1', delta: 2 });
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo[1].cont).toEqual({ '+1/+1': 2 });
  });

  it('embaralhar mantem as cartas e muda a revisao', async () => {
    const { segredo, cliente } = await novaPartida('embaralhar');
    const antes = await estadoAtual(segredo);
    await chamar(cliente, 'embaralhar');
    const depois = await estadoAtual(segredo);
    expect(depois.revisao).toBe(antes.revisao + 1);
    expect(depois.estado.jogadores[1].zonas.grimorio.map((x: any) => x.uid).sort())
      .toEqual(antes.estado.jogadores[1].zonas.grimorio.map((x: any) => x.uid).sort());
  });

  it('passar_fase e passar_vez (so na vez do Claude)', async () => {
    const { segredo, cliente } = await novaPartida('turno');
    const fora = await chamar(cliente, 'passar_vez');
    expect(fora.erro).toBe(true);
    expect(fora.texto).toMatch(/Não é a sua vez/);
    // a pessoa passa a vez na mesa; agora e a vez do Claude
    const base = await estadoAtual(segredo);
    base.estado.vez = 1;
    const { gravarEstado } = await import('./ajuda');
    await gravarEstado(segredo, base.revisao, base.estado);
    await chamar(cliente, 'passar_fase');
    await chamar(cliente, 'passar_fase');
    expect((await estadoAtual(segredo)).estado.etapa).toBe('manutencao');
    const r = await chamar(cliente, 'passar_vez');
    expect(r.texto).toMatch(/vez de Bielan \(turno 2/);
    const e = (await estadoAtual(segredo)).estado;
    expect(e).toMatchObject({ vez: 0, turno: 2, etapa: 'desvirar' });
  });

  it('mensagem aparece no estado (painel da mesa)', async () => {
    const { segredo, cliente } = await novaPartida('mensagem');
    await chamar(cliente, 'mensagem', { texto: 'Vou atacar com a Dina. Você bloqueia?' });
    const e = (await estadoAtual(segredo)).estado;
    expect(e.mensagens).toEqual([expect.objectContaining({ autor: 'Claude', texto: 'Vou atacar com a Dina. Você bloqueia?' })]);
  });

  it('mulligan, buscar no grimorio e olhar o topo', async () => {
    const { cliente } = await novaPartida('busca');
    expect((await chamar(cliente, 'buscar_no_grimorio', { texto: 'sol' })).json.cartas.map((c: any) => c.nome)).toEqual(['Sol Ring']);
    expect((await chamar(cliente, 'olhar_topo', { quantidade: 2 })).json.cartas).toHaveLength(2);
    const m = await chamar(cliente, 'mulligan');
    expect(m.json.compradas).toHaveLength(7);
  });
});

describe('historico e atomicidade', () => {
  it('cada jogada grava no historico com horario e autor', async () => {
    const { segredo, cliente } = await novaPartida('historico');
    await chamar(cliente, 'comprar', { quantidade: 1 });
    await chamar(cliente, 'mensagem', { texto: 'oi' });
    const { log } = (await estadoAtual(segredo)).estado;
    expect(log[0]).toMatch(/^\d\d:\d\d · T1 · Claude \(conector\): disse: oi$/);
    expect(log[1]).toMatch(/^\d\d:\d\d · T1 · Claude \(conector\): comprou 1 carta\(s\)$/);
  });

  it('jogada invalida nao grava nada (nem a revisao muda)', async () => {
    const { segredo, cliente } = await novaPartida('atomica');
    const antes = await estadoAtual(segredo);
    for (const [nome, args] of [
      ['mover_carta', { uid: 'nao-existe', destino: 'campo' }],
      ['virar', { uids: ['nao-existe'] }],
      ['passar_vez', {}],
      ['jogar_carta', { uid: antes.estado.jogadores[0].zonas.mao[0].uid, destino: 'campo' }]
    ] as const) {
      expect((await chamar(cliente, nome, args as any)).erro, nome).toBe(true);
    }
    const depois = await estadoAtual(segredo);
    expect(depois.revisao).toBe(antes.revisao);
    expect(depois.estado).toEqual(antes.estado);
  });

  it('jogadas so valem com a partida em andamento (mensagem vale ate na preparacao)', async () => {
    const prep = estadoEmJogo(); prep.fase = 'preparacao';
    const { cliente } = await novaPartida('preparacao', prep);
    const r = await chamar(cliente, 'comprar', { quantidade: 1 });
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/ainda não começou/);
    expect((await chamar(cliente, 'mensagem', { texto: 'Pronto quando você estiver.' })).erro).toBe(false);
  });

  it('sem jogador marcado como Claude, avisa o que fazer', async () => {
    const e = estadoEmJogo(); e.jogadores[1].controle = 'humano';
    const { cliente } = await novaPartida('sem-ia', e);
    const r = await chamar(cliente, 'ver_mesa');
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/Quem controla/);
  });

  it('IA x IA: cada conector (/j1, /j2) joga com a sua vaga e ve so a propria mao', async () => {
    const e = estadoEmJogo();
    e.jogadores[0].controle = 'ia'; e.jogadores[0].via = 'conector';
    e.jogadores[1].via = 'conector';
    const segredo = segredoDeExemplo('ia-x-ia');
    await criarPartida(segredo, e);
    const um = await conectar(segredo, '/j1'), dois = await conectar(segredo, '/j2');
    const uids = (r: any) => r.json.mao.map((x: any) => x.uid).sort();
    expect(uids(await chamar(um, 'ver_minha_mao'))).toEqual(e.jogadores[0].zonas.mao.map(x => x.uid).sort());
    expect(uids(await chamar(dois, 'ver_minha_mao'))).toEqual(e.jogadores[1].zonas.mao.map(x => x.uid).sort());
    // a jogada sai no nome de quem joga por aquele endereco
    expect((await chamar(um, 'mensagem', { texto: 'oi' })).erro).toBe(false);
    expect((await estadoAtual(segredo)).estado.log[0]).toContain(`${e.jogadores[0].nome} (conector)`);
    // vaga que nao e IA pelo conector, ou que nao existe
    const tres = await conectar(segredo, '/j3');
    expect((await chamar(tres, 'ver_mesa')).texto).toMatch(/não tem a vaga 3/);
    e.jogadores[0].via = 'api';
    await gravarEstado(segredo, (await estadoAtual(segredo)).revisao, e);
    expect((await chamar(um, 'ver_mesa')).texto).toMatch(/vaga 1 .* não está marcada/);
    expect((await SELF.fetch(`${BASE}/mcp/${segredo}/j9`, { method: 'POST' })).status).toBe(404);
  });

  it('partidas diferentes sao isoladas', async () => {
    const a = await novaPartida('iso-a');
    const b = await novaPartida('iso-b');
    await chamar(a.cliente, 'ajustar_vida', { jogador: 'oponente', delta: -10 });
    expect((await estadoAtual(a.segredo)).estado.jogadores[0].vida).toBe(30);
    expect((await estadoAtual(b.segredo)).estado.jogadores[0].vida).toBe(40);
  });
describe('menos chamadas: resumo, ver_mesa desde e executar_acoes', () => {
  it('toda jogada devolve o resumo da mesa com a revisao', async () => {
    const { segredo, cliente } = await novaPartida('resumo');
    const r = await chamar(cliente, 'ajustar_vida', { jogador: 'oponente', delta: -3 });
    const rev = (await estadoAtual(segredo)).revisao;
    expect(r.texto).toContain('[mesa]');
    expect(r.texto).toContain('vida Claude 40 / Bielan 37');
    expect(r.texto).toContain(`revisão ${rev}`);
  });

  it('ver_mesa com desde responde curto se nada mudou e completo se mudou', async () => {
    const { segredo, cliente } = await novaPartida('desde');
    const cheia = await chamar(cliente, 'ver_mesa', {});
    const rev = cheia.json.revisao as number;
    expect(cheia.json.voce.mao.length).toBeGreaterThan(0);
    const igual = await chamar(cliente, 'ver_mesa', { desde: rev });
    expect(igual.json).toMatchObject({ igual: true, revisao: rev });
    expect(igual.texto.length).toBeLessThan(200);
    await chamar(cliente, 'ajustar_vida', { jogador: 'eu', delta: -1 });
    const nova = await chamar(cliente, 'ver_mesa', { desde: rev });
    expect(nova.json.igual).toBeUndefined();
    expect(nova.json.revisao).toBe((await estadoAtual(segredo)).revisao);
  });

  it('executar_acoes faz varias jogadas em uma chamada so (e uma unica revisao)', async () => {
    const { segredo, cliente } = await novaPartida('lote');
    const antes = (await estadoAtual(segredo)).revisao;
    const e0 = (await estadoAtual(segredo)).estado;
    const floresta = uidDaMao(e0, 'Forest', nomes);
    const r = await chamar(cliente, 'executar_acoes', { acoes: [
      { ferramenta: 'jogar_carta', uid: floresta, destino: 'campo' },
      { ferramenta: 'virar', uids: [floresta] },
      { ferramenta: 'ajustar_vida', jogador: 'eu', delta: -2, motivo: 'teste' },
      { ferramenta: 'mensagem', texto: 'jogando em lote' }
    ] });
    expect(r.erro).toBe(false);
    expect(r.json.resultados).toHaveLength(4);
    expect(r.json.mesa).toContain('vida Claude 38');
    const depois = await estadoAtual(segredo);
    expect(depois.revisao).toBe(antes + 1);
    expect(depois.estado.jogadores[1].zonas.campo[0]).toMatchObject({ uid: floresta, virada: true });
  });

  it('ferramentas novas: entra_virada, nota, P/R, resolver pilha, mulligan e prioridade pelo conector', async () => {
    const { segredo, cliente } = await novaPartida('rodada');
    const e0 = (await estadoAtual(segredo)).estado;
    const floresta = uidDaMao(e0, 'Forest', nomes), urso = uidDaMao(e0, 'Grizzly Bears', nomes), raio = uidDaMao(e0, 'Lightning Bolt', nomes);
    const r = await chamar(cliente, 'executar_acoes', { acoes: [
      { ferramenta: 'jogar_carta', uid: floresta, destino: 'campo', entra_virada: true },
      { ferramenta: 'jogar_carta', uid: urso, destino: 'campo' },
      { ferramenta: 'anotar', uid: urso, texto: 'Mardu' },
      { ferramenta: 'definir_pt', uid: urso, modificador: '+1/+1' },
      { ferramenta: 'jogar_carta', uid: raio, destino: 'pilha', alvo: 'o oponente' },
      { ferramenta: 'resolver_pilha' },
      { ferramenta: 'ficar_com_a_mao' }
    ] });
    expect(r.erro, r.texto).toBe(false);
    const e = (await estadoAtual(segredo)).estado;
    const campo = e.jogadores[1].zonas.campo;
    expect(campo.find((x: any) => x.uid === floresta).virada).toBe(true);
    expect(campo.find((x: any) => x.uid === urso)).toMatchObject({ nota: 'Mardu', ptMod: '+1/+1' });
    expect(e.jogadores[1].zonas.cemiterio.map((x: any) => x.uid)).toContain(raio);
    // prioridade: a pessoa passou a vez e o Claude responde
    const p = (await estadoAtual(segredo));
    p.estado.vez = 0; p.estado.prioridade = { de: 0, para: 1 };
    const gr = await gravarEstado(segredo, p.revisao, p.estado);
    expect(gr.status).toBe(200);
    const v = await chamar(cliente, 'ver_mesa');
    expect(v.json.prioridade).toMatch(/passar_prioridade/);
    const pp = await chamar(cliente, 'passar_prioridade');
    expect(pp.erro).toBe(false);
    expect((await estadoAtual(segredo)).estado).toMatchObject({ vez: 1, etapa: 'desvirar' });
  });

  it('executar_acoes e tudo ou nada: uma falha nao aplica nenhuma e diz qual foi', async () => {
    const { segredo, cliente } = await novaPartida('lote-erro');
    const antes = await estadoAtual(segredo);
    const floresta = uidDaMao(antes.estado, 'Forest', nomes);
    const r = await chamar(cliente, 'executar_acoes', { acoes: [
      { ferramenta: 'jogar_carta', uid: floresta, destino: 'campo' },
      { ferramenta: 'virar', uids: ['nao-existe'] }
    ] });
    expect(r.erro).toBe(true);
    expect(r.texto).toMatch(/Ação 2 \(virar\) falhou/);
    expect(r.texto).toMatch(/Nada foi aplicado/);
    const depois = await estadoAtual(segredo);
    expect(depois.revisao).toBe(antes.revisao);
    expect(depois.estado.jogadores[1].zonas.campo).toHaveLength(0);
    // parâmetro inválido também é recusado antes de tocar na mesa
    const ruim = await chamar(cliente, 'executar_acoes', { acoes: [{ ferramenta: 'ajustar_vida', jogador: 'eu' }] });
    expect(ruim.erro).toBe(true);
    expect(ruim.texto).toMatch(/Ação 1 \(ajustar_vida\): parâmetros inválidos/);
  });
});
});

describe('segredo, historico, ajuda e desfazer', () => {
  it('respostas com cartas ocultas lembram do segredo', async () => {
    const { cliente } = await novaPartida('segredo');
    expect((await chamar(cliente, 'comprar', { quantidade: 1 })).json.segredo).toMatch(/oculta/);
    expect(cliente.getInstructions()!.indexOf('SEGREDO')).toBeLessThan(300);
    expect((await chamar(cliente, 'ajuda')).texto).toMatch(/Desfazer/);
  });

  it('ver_mesa traz em ordem o que a pessoa fez desde a ultima jogada da IA', async () => {
    const { segredo, cliente } = await novaPartida('desde-jogada');
    await chamar(cliente, 'ajustar_vida', { jogador: 'eu', delta: -1 });
    const base = await estadoAtual(segredo);
    const novos = Array.from({ length: 15 }, (_, i) => '10:00 · T1 · Bielan: acao ' + (15 - i));
    base.estado.log = [...novos, ...base.estado.log];
    await gravarEstado(segredo, base.revisao, base.estado);
    await chamar(cliente, 'mensagem', { texto: 'vi' });
    const desde = (await chamar(cliente, 'ver_mesa')).json.desdeSuaUltimaJogada as string[];
    expect(desde).toHaveLength(16);
    expect(desde[0]).toBe('T1 · Bielan: acao 1');
    expect(desde[14]).toBe('T1 · Bielan: acao 15');
    const hist = (await chamar(cliente, 'ver_historico', { quantidade: 2 })).json as string[];
    expect(hist[1]).toContain('disse: vi');
  });

  it('desfazer volta a jogada da IA, mas nao depois que a pessoa mexe', async () => {
    const { segredo, cliente } = await novaPartida('desfazer');
    const antes = (await estadoAtual(segredo)).estado;
    expect((await chamar(cliente, 'desfazer')).erro).toBe(true);
    await chamar(cliente, 'comprar', { quantidade: 2 });
    await chamar(cliente, 'mensagem', { texto: 'ops' });
    const r = await chamar(cliente, 'desfazer');
    expect(r.erro, r.texto).toBe(false);
    const e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores).toEqual(antes.jogadores);
    expect(e.mensagens).toHaveLength(1);
    expect(e.log[0]).toContain('desfez');
    // a pessoa mexe depois: o passo dela também pode ser desfeito
    await chamar(cliente, 'ajustar_vida', { jogador: 'eu', delta: -1 });
    const base = await estadoAtual(segredo);
    base.estado.jogadores[0].vida -= 3;
    await gravarEstado(segredo, base.revisao, base.estado);
    const r2 = await chamar(cliente, 'desfazer');
    expect(r2.erro, r2.texto).toBe(false);
    expect((await estadoAtual(segredo)).estado.jogadores[0].vida).toBe(base.estado.jogadores[0].vida + 3);
  });

  it('desfazer com "ate" volta as jogadas da pessoa para responder a um lance', async () => {
    const { segredo, cliente } = await novaPartida('desfazer-ate');
    const inicio = await estadoAtual(segredo);
    const vida0 = inicio.estado.jogadores[0].vida;
    // a pessoa faz três jogadas, uma por gravação, cada uma com sua linha no histórico
    let rev = inicio.revisao, estado = inicio.estado;
    const falas = ['Bielan: lanca Raio', 'Bielan: ataca com Urso', 'Bielan: passou a vez'];
    for (const [i, fala] of falas.entries()) {
      estado = structuredClone(estado);
      estado.jogadores[0].vida -= 1;
      estado.log.unshift(`10:0${i} · T1 · ${fala}`); estado.seq = (estado.seq ?? 0) + 1;
      await gravarEstado(segredo, rev, estado);
      rev = (await estadoAtual(segredo)).revisao;
    }
    const r = await chamar(cliente, 'desfazer', { ate: 'ataca com Urso' });
    expect(r.erro, r.texto).toBe(false);
    expect(r.texto).toContain('ataca com Urso');
    expect(r.texto).toContain('passou a vez');
    expect(r.texto).not.toContain('lanca Raio');
    const e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[0].vida).toBe(vida0 - 1); // ficou só a primeira jogada
    expect(e.log[0]).toContain('desfez 2 passo(s)');
    expect((await chamar(cliente, 'desfazer', { ate: 'texto que nao existe' })).erro).toBe(true);
  });
});

describe('combate: atacar e bloquear', () => {
  it('a IA ataca, a pessoa marca o bloqueio na mesa e a IA le o combate', async () => {
    const { segredo, cliente } = await novaPartida('combate-ia');
    let base = await estadoAtual(segredo);
    const urso = uidDaMao(base.estado, 'Grizzly Bears', nomes);
    // vez do Claude; a pessoa tem uma criatura no campo
    base.estado.vez = 1;
    base.estado.jogadores[0].zonas.campo.push(base.estado.jogadores[0].zonas.mao.pop());
    await gravarEstado(segredo, base.revisao, base.estado);
    await chamar(cliente, 'jogar_carta', { uid: urso, destino: 'campo' });
    const r = await chamar(cliente, 'atacar', { uids: [urso] });
    expect(r.erro, r.texto).toBe(false);
    let e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo[0]).toMatchObject({ uid: urso, virada: true, atacando: true });
    expect(e.etapa).toBe('combate');
    // a pessoa escolhe o bloqueador na mesa
    base = await estadoAtual(segredo);
    const bloqueador = base.estado.jogadores[0].zonas.campo[0].uid;
    base.estado.jogadores[0].zonas.campo[0].bloqueia = urso;
    await gravarEstado(segredo, base.revisao, base.estado);
    const v = await chamar(cliente, 'ver_mesa');
    expect(v.json.combate).toEqual([expect.objectContaining({
      atacante: expect.objectContaining({ uid: urso }), bloqueadaPor: [expect.objectContaining({ uid: bloqueador })] })]);
    expect(v.json.voce.campo[0].atacando).toBe(true);
    // sair do combate limpa as marcas
    await chamar(cliente, 'passar_fase', { para: 'principal2' });
    e = (await estadoAtual(segredo)).estado;
    expect(e.jogadores[1].zonas.campo[0].atacando).toBeUndefined();
    expect(e.jogadores[0].zonas.campo[0].bloqueia).toBeUndefined();
  });

  it('a pessoa ataca e a IA declara o bloqueio (so contra quem ataca)', async () => {
    const { segredo, cliente } = await novaPartida('combate-pessoa');
    const base = await estadoAtual(segredo);
    const urso = uidDaMao(base.estado, 'Grizzly Bears', nomes);
    base.estado.jogadores[0].zonas.campo.push({ ...base.estado.jogadores[0].zonas.mao.pop(), atacando: true, virada: true });
    const atacante = base.estado.jogadores[0].zonas.campo[0].uid;
    await gravarEstado(segredo, base.revisao, base.estado);
    await chamar(cliente, 'jogar_carta', { uid: urso, destino: 'campo' });
    const ver = await chamar(cliente, 'ver_mesa');
    expect(ver.json.combate[0].atacante.uid).toBe(atacante);
    expect((await chamar(cliente, 'bloquear', { bloqueador_uid: urso, atacante_uid: urso })).erro).toBe(true);
    const ok = await chamar(cliente, 'bloquear', { bloqueador_uid: urso, atacante_uid: atacante });
    expect(ok.erro, ok.texto).toBe(false);
    expect((await chamar(cliente, 'ver_mesa')).json.combate[0].bloqueadaPor[0].uid).toBe(urso);
    expect((await estadoAtual(segredo)).estado.jogadores[1].zonas.campo[0].bloqueia).toBe(atacante);
    await chamar(cliente, 'bloquear', { bloqueador_uid: urso });
    expect((await estadoAtual(segredo)).estado.jogadores[1].zonas.campo[0].bloqueia).toBeUndefined();
    // atacar fora da vez e recusado
    expect((await chamar(cliente, 'atacar', { uids: [urso] })).erro).toBe(true);
  });
});
