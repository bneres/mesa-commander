// Testes da API da mesa: estado, controle de versao, avisos (WebSocket e SSE), polling, seguranca e limpeza.
import { SELF, env, runDurableObjectAlarm } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { BASE, api, chamar, conectar, criarPartida, gravarEstado, lerEstado, lerEventos, ouvirWs, runInDurableObject, stubDaPartida } from './ajuda';
import { cartasDeExemplo, estadoEmJogo, segredoDeExemplo } from './fixtures';

describe('estado da partida (GET/PUT)', () => {
  it('partida nova: GET diz que esta vazia; o primeiro PUT (base 0) cria', async () => {
    const s = segredoDeExemplo('sync-nova');
    const vazia = await lerEstado(s);
    expect(vazia.status).toBe(404);
    expect(vazia.corpo).toMatchObject({ vazia: true, revisao: 0 });
    const criada = await gravarEstado(s, 0, estadoEmJogo(), { cartas: cartasDeExemplo });
    expect(criada).toMatchObject({ status: 200, corpo: { ok: true, revisao: 1 } });
    const lida = await lerEstado(s, '?cache=1');
    expect(lida.status).toBe(200);
    expect(lida.corpo.revisao).toBe(1);
    expect(lida.corpo.estado).toEqual(estadoEmJogo());
    expect(Object.keys(lida.corpo.cartas).sort()).toEqual(Object.keys(cartasDeExemplo).sort());
    // sem ?cache=1 o cache nao vai junto (economiza banda a cada sincronizacao)
    expect((await lerEstado(s)).corpo.cartas).toBeUndefined();
  });

  it('o estado volta identico ao que a mesa gravou (mesmo formato JSON)', async () => {
    const s = segredoDeExemplo('sync-formato');
    const e = estadoEmJogo();
    (e as any).campoDesconhecidoDaMesa = { x: [1, 2] }; // campos que a mesa acrescentar no futuro nao se perdem
    e.jogadores[0].lista = 'Commander\n1 Atraxa';
    await gravarEstado(s, 0, e);
    expect((await lerEstado(s)).corpo.estado).toEqual(e);
  });

  it('cartas novas sao somadas as que o servidor ja tem', async () => {
    const s = segredoDeExemplo('sync-cartas');
    const r1 = await gravarEstado(s, 0, estadoEmJogo(), { cartas: { a: { nome: 'A' } } });
    await gravarEstado(s, r1.corpo.revisao, estadoEmJogo(), { cartas: { b: { nome: 'B' }, ruim: 5 } });
    const { corpo } = await lerEstado(s, '?cache=1');
    expect(Object.keys(corpo.cartas).sort()).toEqual(['a', 'b']);
  });

  it('substituirCartas (nova partida) descarta as cartas que a mesa nao manda mais, tambem do disco', async () => {
    const s = segredoDeExemplo('sync-substituir');
    const r1 = await gravarEstado(s, 0, estadoEmJogo(), { cartas: { a: { nome: 'A' }, b: { nome: 'B' } } });
    await gravarEstado(s, r1.corpo.revisao, estadoEmJogo(), { cartas: { c: { nome: 'C' } }, substituirCartas: true });
    expect(Object.keys((await lerEstado(s, '?cache=1')).corpo.cartas)).toEqual(['c']);
    const stub = await stubDaPartida(s);
    const disco = await runInDurableObject(stub, async (_i, state) => [...(await state.storage.list({ prefix: 'c:' })).keys()]);
    expect(disco).toEqual(['c:c']);
  });

  it('o estado e as cartas ficam guardados no armazenamento do Durable Object', async () => {
    const s = segredoDeExemplo('sync-disco');
    await criarPartida(s);
    const stub = await stubDaPartida(s);
    const guardado = await runInDurableObject(stub, async (_i, state) => ({
      meta: await state.storage.get<any>('meta'),
      estado: await state.storage.get<any>('estado'),
      cartas: [...(await state.storage.list({ prefix: 'c:' })).keys()].sort(),
      alarme: await state.storage.getAlarm()
    }));
    expect(guardado.meta.revisao).toBe(1);
    expect(guardado.estado.jogadores[1].nome).toBe('Claude');
    expect(guardado.cartas).toEqual(Object.keys(cartasDeExemplo).map(id => 'c:' + id).sort());
    expect(guardado.alarme).toBeGreaterThan(Date.now() + 29 * 24 * 3600 * 1000); // limpeza em 30 dias
  });

  it('PUT invalido e recusado', async () => {
    const s = segredoDeExemplo('sync-invalido');
    const put = (corpo: string) => SELF.fetch(api(s), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: corpo });
    expect((await put('{nao e json')).status).toBe(400);
    expect((await put(JSON.stringify({ estado: estadoEmJogo() }))).status).toBe(400); // sem base
    expect((await put(JSON.stringify({ base: 0, estado: { versao: 1 } }))).status).toBe(400);
    expect((await put(JSON.stringify({ base: 0, estado: { ...estadoEmJogo(), versao: 9 } }))).status).toBe(400);
    expect((await lerEstado(s)).status).toBe(404); // nada foi gravado
  });

  it('corpo acima de 2 MB e recusado', async () => {
    const s = segredoDeExemplo('sync-grande');
    const r = await SELF.fetch(api(s), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(2 * 1024 * 1024 + 10) });
    expect(r.status).toBe(413);
  });
});

describe('controle de versao', () => {
  it('PUT com base velha recebe 409 com o estado mais novo e nao sobrescreve nada', async () => {
    const s = segredoDeExemplo('versao-conflito');
    const rev = await criarPartida(s);
    // o Claude joga (revisao 2) enquanto a mesa ainda esta na revisao 1
    const cliente = await conectar(s);
    await chamar(cliente, 'ajustar_vida', { jogador: 'oponente', delta: -7 });
    const deMesa = estadoEmJogo(); deMesa.jogadores[0].nome = 'Bielan (editado)';
    const r = await gravarEstado(s, rev, deMesa);
    expect(r.status).toBe(409);
    expect(r.corpo).toMatchObject({ erro: 'conflito', revisao: rev + 1 });
    expect(r.corpo.estado.jogadores[0].vida).toBe(33); // a jogada do Claude veio junto
    const atual = await lerEstado(s);
    expect(atual.corpo.estado.jogadores[0]).toMatchObject({ nome: 'Bielan', vida: 33 });
    // a mesa adota o estado novo e grava de novo com a base certa
    const ok = await gravarEstado(s, r.corpo.revisao, { ...r.corpo.estado, turno: 5 });
    expect(ok.status).toBe(200);
    expect(ok.corpo.revisao).toBe(rev + 2);
  });

  it('duas gravacoes com a mesma base: so a primeira vence', async () => {
    const s = segredoDeExemplo('versao-corrida');
    const rev = await criarPartida(s);
    const [a, b] = await Promise.all([gravarEstado(s, rev), gravarEstado(s, rev)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await lerEstado(s)).corpo.revisao).toBe(rev + 1);
  });

  it('base futura ou em partida apagada tambem e conflito', async () => {
    const s = segredoDeExemplo('versao-futura');
    expect((await gravarEstado(s, 5)).status).toBe(409);
    const novo = await gravarEstado(s, 0);
    expect(novo.status).toBe(200);
  });

  it('jogadas seguidas do Claude e da mesa mantem a revisao crescendo de 1 em 1', async () => {
    const s = segredoDeExemplo('versao-serie');
    let rev = await criarPartida(s);
    const cliente = await conectar(s);
    await chamar(cliente, 'comprar', { quantidade: 1 }); rev++;
    expect((await lerEstado(s)).corpo.revisao).toBe(rev);
    const e = (await lerEstado(s)).corpo.estado; e.turno = 2;
    expect((await gravarEstado(s, rev, e)).corpo.revisao).toBe(rev + 1);
  });
});

describe('polling (?desde=N)', () => {
  it('responde curtinho quando nada mudou e o estado quando mudou', async () => {
    const s = segredoDeExemplo('poll');
    const rev = await criarPartida(s);
    expect((await lerEstado(s, `?desde=${rev}`)).corpo).toEqual({ igual: true, revisao: rev });
    const cliente = await conectar(s);
    await chamar(cliente, 'mensagem', { texto: 'oi' });
    const novo = await lerEstado(s, `?desde=${rev}`);
    expect(novo.corpo.igual).toBeUndefined();
    expect(novo.corpo).toMatchObject({ revisao: rev + 1 });
    expect(novo.corpo.estado.mensagens[0].texto).toBe('oi');
  });
});

describe('avisos em tempo real (WebSocket)', () => {
  it('avisa quando o Claude joga e quando outro aparelho grava; conflito nao avisa', async () => {
    const s = segredoDeExemplo('ws');
    const rev = await criarPartida(s);
    const mesa = await ouvirWs(s);
    expect(await mesa.proximo()).toEqual({ revisao: rev, autor: 'servidor' });
    const cliente = await conectar(s);
    await chamar(cliente, 'comprar', { quantidade: 1 });
    expect(await mesa.proximo()).toEqual({ revisao: rev + 1, autor: 'claude' });
    const e = (await lerEstado(s)).corpo.estado;
    await gravarEstado(s, rev + 1, e, { autor: 'mesa' });
    expect(await mesa.proximo()).toEqual({ revisao: rev + 2, autor: 'mesa' });
    await gravarEstado(s, rev, e); // conflito
    await chamar(cliente, 'mensagem', { texto: 'x' });
    expect(await mesa.proximo()).toEqual({ revisao: rev + 3, autor: 'claude' });
    mesa.fechar();
  });

  it('quatro mesas e uma pagina antiga (SSE) recebem o mesmo aviso; quem saiu nao atrapalha', async () => {
    const s = segredoDeExemplo('ws-varias');
    const rev = await criarPartida(s);
    const mesas = await Promise.all([1, 2, 3, 4].map(() => ouvirWs(s)));
    const antiga = lerEventos(await SELF.fetch(api(s, 'eventos')));
    for (const m of mesas) await m.proximo();
    await antiga.proximo();
    const cliente = await conectar(s);
    await chamar(cliente, 'embaralhar');
    for (const m of [...mesas, antiga]) expect(await m.proximo()).toEqual({ revisao: rev + 1, autor: 'claude' });
    mesas[0].fechar(); await mesas[0].fechou;
    await chamar(cliente, 'embaralhar');
    for (const m of [...mesas.slice(1), antiga]) expect(await m.proximo()).toMatchObject({ revisao: rev + 2 });
    await antiga.fechar(); mesas.forEach(m => m.fechar());
  });

  it('partidas diferentes nao recebem avisos uma da outra', async () => {
    const s1 = segredoDeExemplo('ws-iso1'), s2 = segredoDeExemplo('ws-iso2');
    await criarPartida(s1); await criarPartida(s2);
    const mesa = await ouvirWs(s1);
    await mesa.proximo();
    await chamar(await conectar(s2), 'embaralhar');
    await expect(mesa.proximo(400)).rejects.toThrow(/a tempo/);
    mesa.fechar();
  });

  it('responde ao ping e, ao reconectar, informa a revisao do que a mesa perdeu', async () => {
    const s = segredoDeExemplo('ws-volta');
    const rev = await criarPartida(s);
    const antes = await ouvirWs(s);
    await antes.proximo();
    antes.ws.send('ping');
    expect(await antes.bruta()).toBe('pong');
    antes.fechar(); await antes.fechou;
    await chamar(await conectar(s), 'comprar', { quantidade: 1 }); // jogada com a mesa desconectada
    const depois = await ouvirWs(s);
    expect(await depois.proximo()).toEqual({ revisao: rev + 1, autor: 'servidor' });
    depois.fechar();
  });

  it('usa a conexao que deixa hibernar e nenhum relogio', async () => {
    const s = segredoDeExemplo('ws-hiberna');
    await criarPartida(s);
    const mesa = await ouvirWs(s);
    await mesa.proximo();
    const visto = await runInDurableObject(await stubDaPartida(s), async (i, state) => ({ conexoes: state.getWebSockets().length, sse: (i as any).clientes.size }));
    expect(visto).toEqual({ conexoes: 1, sse: 0 }); // so as conexoes SSE antigas criam relogio
    mesa.fechar();
  });

  it('apagar do servidor encerra as conexoes', async () => {
    const s = segredoDeExemplo('ws-apagar');
    await criarPartida(s);
    const mesa = await ouvirWs(s);
    await mesa.proximo();
    await SELF.fetch(`${BASE}/api/${s}`, { method: 'DELETE' });
    expect(await mesa.fechou).toBe(1000);
    expect((await lerEstado(s)).status).toBe(404);
  });

  it('pedido comum em /ws e segredo invalido sao recusados', async () => {
    expect((await SELF.fetch(api(segredoDeExemplo('ws-comum'), 'ws'))).status).toBe(426);
    expect((await SELF.fetch(`${BASE}/api/curto/ws`, { headers: { upgrade: 'websocket' } })).status).toBe(404);
  });

  it('com ORIGEM_PERMITIDA restrita, outra pagina nao conecta', async () => {
    const s = segredoDeExemplo('ws-origem');
    const restrito = { ...env, ORIGEM_PERMITIDA: 'https://minha.mesa' };
    const pedir = (origin: string) => worker.fetch(new Request(api(s, 'ws'), { headers: { upgrade: 'websocket', origin } }), restrito);
    expect((await pedir('https://outra.pagina')).status).toBe(403);
    const boa = await pedir('https://minha.mesa');
    expect(boa.status).toBe(101);
    boa.webSocket!.accept(); boa.webSocket!.close(1000);
  });
});

describe('leitura das cartas so quando preciso (cada linha lida conta na cota)', () => {
  // O objeto recem-acordado e simulado com cartas = null, que e como o construtor o deixa.
  const adormecer = async (s: string) => runInDurableObject(await stubDaPartida(s), async i => { (i as any).cartas = null; });
  const lidas = async (s: string) => runInDurableObject(await stubDaPartida(s), async i => (i as any).cartas !== null);

  it('gravar da mesa e consultar nao leem as cartas; a jogada da IA le', async () => {
    const s = segredoDeExemplo('preguica');
    const rev = await criarPartida(s);
    await adormecer(s);
    await gravarEstado(s, rev, estadoEmJogo(), { cartas: { nova: { nome: 'Nova' } } });
    await lerEstado(s, `?desde=${rev + 1}`);
    expect(await lidas(s)).toBe(false);
    // a carta gravada sem ler as outras nao se perde, nem faz as outras se perderem
    expect(Object.keys((await lerEstado(s, '?cache=1')).corpo.cartas).sort()).toEqual([...Object.keys(cartasDeExemplo), 'nova'].sort());
    await adormecer(s);
    const vista = await chamar(await conectar(s), 'ver_mesa');
    expect(vista.erro).toBe(false);
    expect(await lidas(s)).toBe(true);
  });

  it('nova partida logo depois de acordar tambem limpa as cartas antigas do disco', async () => {
    const s = segredoDeExemplo('preguica-nova');
    const rev = await criarPartida(s);
    await adormecer(s);
    await gravarEstado(s, rev, estadoEmJogo(), { cartas: { c: { nome: 'C' } }, substituirCartas: true });
    await adormecer(s);
    expect(Object.keys((await lerEstado(s, '?cache=1')).corpo.cartas)).toEqual(['c']);
  });
});

describe('eventos pelo caminho antigo (SSE)', () => {
  it('avisa a mesa quando o Claude joga e quando outro aparelho grava', async () => {
    const s = segredoDeExemplo('sse');
    const rev = await criarPartida(s);
    const resp = await SELF.fetch(api(s, 'eventos'));
    expect(resp.status).toBe(200);
    expect(resp.headers.get('content-type')).toContain('text/event-stream');
    const eventos = lerEventos(resp);
    try {
      // 1o evento: a revisao atual, para a mesa saber se perdeu algo enquanto reconectava
      expect(await eventos.proximo()).toEqual({ revisao: rev, autor: 'servidor' });
      const cliente = await conectar(s);
      await chamar(cliente, 'comprar', { quantidade: 1 });
      expect(await eventos.proximo()).toEqual({ revisao: rev + 1, autor: 'claude' });
      const e = (await lerEstado(s)).corpo.estado;
      await gravarEstado(s, rev + 1, e, { autor: 'mesa' });
      expect(await eventos.proximo()).toEqual({ revisao: rev + 2, autor: 'mesa' });
      // gravacao recusada (conflito) nao gera evento: a proxima jogada valida tem a revisao seguinte
      await gravarEstado(s, rev, e);
      await chamar(cliente, 'mensagem', { texto: 'x' });
      expect(await eventos.proximo()).toEqual({ revisao: rev + 3, autor: 'claude' });
    } finally {
      await eventos.fechar();
    }
  });

  it('varias abas recebem o mesmo aviso', async () => {
    const s = segredoDeExemplo('sse-varias');
    const rev = await criarPartida(s);
    const a = lerEventos(await SELF.fetch(api(s, 'eventos')));
    const b = lerEventos(await SELF.fetch(api(s, 'eventos')));
    try {
      await a.proximo(); await b.proximo();
      await chamar(await conectar(s), 'embaralhar');
      expect(await a.proximo()).toMatchObject({ revisao: rev + 1 });
      expect(await b.proximo()).toMatchObject({ revisao: rev + 1 });
    } finally { await a.fechar(); await b.fechar(); }
  });

  it('partidas diferentes nao recebem avisos uma da outra', async () => {
    const s1 = segredoDeExemplo('sse-iso1'), s2 = segredoDeExemplo('sse-iso2');
    await criarPartida(s1); await criarPartida(s2);
    const ouvinte = lerEventos(await SELF.fetch(api(s1, 'eventos')));
    try {
      await ouvinte.proximo();
      await chamar(await conectar(s2), 'embaralhar');
      await expect(ouvinte.proximo(400)).rejects.toThrow(/a tempo/);
    } finally { await ouvinte.fechar(); }
  });
});

describe('seguranca do segredo', () => {
  it('sem segredo ou com segredo curto/invalido, nada e lido nem gravado', async () => {
    for (const caminho of ['/mcp', '/mcp/', '/api//estado', '/api', '/api/']) {
      const r = await SELF.fetch(BASE + caminho, { method: caminho.startsWith('/mcp') ? 'POST' : 'GET' });
      expect(r.status, caminho).toBe(401);
    }
    for (const segredo of ['curto', 'a'.repeat(31), 'a'.repeat(129), 'com espaco ' + 'a'.repeat(30), 'ponto.' + 'a'.repeat(30)]) {
      const get = await SELF.fetch(`${BASE}/api/${encodeURIComponent(segredo)}/estado`);
      expect(get.status, segredo).toBe(404);
      const put = await SELF.fetch(`${BASE}/api/${encodeURIComponent(segredo)}/estado`, { method: 'PUT', body: JSON.stringify({ base: 0, estado: estadoEmJogo() }) });
      expect(put.status, segredo).toBe(404);
      const mcp = await SELF.fetch(`${BASE}/mcp/${encodeURIComponent(segredo)}`, { method: 'POST', body: '{}' });
      expect(mcp.status, segredo).toBe(404);
    }
  });

  it('o segredo certo nao abre outra partida e caminhos desconhecidos dao 404', async () => {
    const s = segredoDeExemplo('seg-certo');
    await criarPartida(s);
    expect((await lerEstado(segredoDeExemplo('seg-errado'))).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/api/${s}/outra-coisa`)).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/mcp/${s}/extra`, { method: 'POST' })).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/qualquer`)).status).toBe(404);
    expect((await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`)).status).toBe(404);
  });

  it('a pagina inicial nao revela nada de partidas', async () => {
    const r = await SELF.fetch(BASE + '/');
    expect(r.status).toBe(200);
    expect(await r.text()).not.toMatch(/segredo-de-teste/);
  });

  it('o armazenamento nao guarda o segredo (o nome do Durable Object e o hash dele)', async () => {
    const s = segredoDeExemplo('seg-hash');
    await criarPartida(s);
    const stub = await stubDaPartida(s);
    const tudo = await runInDurableObject(stub, async (_i, state) => JSON.stringify([...(await state.storage.list()).entries()]));
    expect(tudo).not.toContain(s);
  });
});

describe('CORS (a mesa fica em outro dominio)', () => {
  it('responde ao preflight e libera a origem', async () => {
    const s = segredoDeExemplo('cors');
    const pre = await SELF.fetch(api(s), { method: 'OPTIONS', headers: { origin: 'https://bneres.github.io', 'access-control-request-method': 'PUT' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-origin')).toBe('*');
    expect(pre.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(pre.headers.get('access-control-allow-headers')).toContain('content-type');
    const get = await SELF.fetch(api(s), { headers: { origin: 'https://bneres.github.io' } });
    expect(get.headers.get('access-control-allow-origin')).toBe('*');
    // tambem nas respostas de erro e nos eventos
    expect((await SELF.fetch(`${BASE}/api/curto/estado`)).headers.get('access-control-allow-origin')).toBe('*');
    await criarPartida(s);
    const ev = await SELF.fetch(api(s, 'eventos'));
    expect(ev.headers.get('access-control-allow-origin')).toBe('*');
    await ev.body!.cancel();
  });
});

describe('apagar e limpeza', () => {
  it('DELETE apaga a partida (e o segredo continua valido para criar outra)', async () => {
    const s = segredoDeExemplo('apagar');
    await criarPartida(s);
    const r = await SELF.fetch(`${BASE}/api/${s}`, { method: 'DELETE' });
    expect(r.status).toBe(200);
    expect((await lerEstado(s)).status).toBe(404);
    const cliente = await conectar(s);
    expect((await chamar(cliente, 'ver_mesa')).erro).toBe(true);
    expect((await gravarEstado(s, 0)).status).toBe(200);
  });

  it('o alarme apaga a partida parada ha 30 dias e mantem a que esta em uso', async () => {
    const s = segredoDeExemplo('alarme');
    await criarPartida(s);
    const stub = await stubDaPartida(s);
    // em uso: o alarme so reagenda
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await lerEstado(s)).status).toBe(200);
    // parada: o alarme apaga tudo
    // (o relógio do Durable Object é o da própria instância: recuamos o último uso em 31 dias)
    const recuar = async (instancia: { meta: { atualizadoEm: number } }) => { instancia.meta.atualizadoEm = Date.now() - 31 * 24 * 3600 * 1000; };
    await runInDurableObject(stub as never, recuar as never);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await lerEstado(s)).status).toBe(404);
  });
});
