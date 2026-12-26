// Durable Object da partida: guarda o estado de UMA partida (o mesmo JSON da mesa),
// atende o MCP (/mcp), a API da mesa (/estado, /ws) e avisa quem está ouvindo
// quando o estado muda. Como o DO processa um pedido de cada vez, duas jogadas nunca
// se atropelam; a "revisão" evita que a mesa sobrescreva uma jogada do Claude.
//
// HIBERNAÇÃO: a Cloudflare cobra o tempo em que este objeto fica acordado. Com a mesa parada ele
// precisa poder dormir, e só dorme sem setTimeout/setInterval pendente e sem pedido em andamento.
// Por isso os avisos vão por WebSocket com a API de hibernação: a conexão continua aberta enquanto
// o objeto dorme. Ao dormir, TUDO que está só na memória se perde e o construtor roda de novo:
// o que precisa durar vai para o armazenamento, e a lista de mesas conectadas vem do ctx.getWebSockets().

import { DurableObject } from 'cloudflare:workers';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { criarServidorMcp, type ApiPartida } from './ferramentas';
import { criarAtor, ErroJogo, filtrarCartas, indiceDaIA, registrar, relogio, resumoMesa, validarEstado } from './logica';
import type { Cartas, CartaInfo, Env, Estado, Mesa } from './tipos';

interface Meta { revisao: number; criadaEm: number; atualizadoEm: number }
// conexão antiga (SSE), só para páginas que ainda não foram atualizadas
interface Cliente { escritor: WritableStreamDefaultWriter<Uint8Array>; relogio: ReturnType<typeof setInterval>; limite: ReturnType<typeof setTimeout> }

// Passos que dá para desfazer (jogadas da IA e da pessoa, na ordem). O histórico e os recados não voltam atrás: ficam
// fora da foto, que também deixa de fora as listas do deck (pesadas e imutáveis durante o jogo).
const MAX_DESFAZER = 40;
const PESADOS = ['lista', 'itens', 'naoEncontradas', 'tokensIgnorados'];
const foto = (e: Estado): Estado => ({
  ...e, log: [], mensagens: [], seq: undefined,
  jogadores: e.jogadores.map(j => Object.fromEntries(Object.entries(j).filter(([k]) => !PESADOS.includes(k))) as unknown as Estado['jogadores'][number])
});
// um passo guardado: a foto de antes e quantas linhas o log tinha então (para dizer o que foi desfeito)
interface Passo { e: Estado; seq: number }
const passoDe = (e: Estado): Passo => ({ e: foto(e), seq: e.seq ?? 0 });
const mudou = (a: Estado, b: Estado) => JSON.stringify(foto(a)) !== JSON.stringify(foto(b));
const TRINTA_DIAS = 30 * 24 * 3600 * 1000;
const MAX_CORPO = 2 * 1024 * 1024; // 2 MB: sobra para duas listas de 100 cartas com o cache do Scryfall
const SSE_MAX_MS = 5 * 60 * 1000; // a conexão de eventos é renovada a cada 5 min (o navegador reconecta sozinho)
const SSE_PING_MS = 20 * 1000;
const codificar = new TextEncoder();

const json = (corpo: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

export class Partida extends DurableObject<Env> {
  private meta: Meta = { revisao: 0, criadaEm: 0, atualizadoEm: 0 };
  private estado: Estado | null = null;
  // null = ainda não lidas do disco nesta "acordada" (ver carregarCartas)
  private cartas: Cartas | null = null;
  // fotos de antes de cada passo (da IA ou da pessoa), do mais antigo ao mais novo
  private anteriores: Passo[] = [];
  private clientes = new Set<Cliente>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // ping da mesa respondido pela própria Cloudflare, sem acordar o objeto
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // carrega do disco antes de atender qualquer pedido. As cartas ficam de fora: são centenas de
    // linhas, e o objeto acorda muitas vezes por partida (cada linha lida conta na cota diária)
    ctx.blockConcurrencyWhile(async () => {
      const [meta, estado] = await Promise.all([ctx.storage.get<Meta>('meta'), ctx.storage.get<Estado>('estado')]);
      if (meta) this.meta = meta;
      if (estado) this.estado = estado;
      const guardados = (await ctx.storage.get<Array<Passo | Estado>>('anteriores')) ?? [];
      this.anteriores = guardados.map(x => ('e' in x ? x : { e: x as Estado, seq: 0 }));
    });
  }

  // Lê as cartas do disco na primeira vez que alguém precisa delas (jogada de IA ou aparelho novo entrando).
  private async carregarCartas(): Promise<Cartas> {
    if (this.cartas) return this.cartas;
    const guardadas = await this.ctx.storage.list<CartaInfo>({ prefix: 'c:' });
    // outro pedido pode ter carregado enquanto este esperava: fica valendo um objeto só
    return this.cartas ??= Object.fromEntries([...guardadas].map(([k, v]) => [k.slice(2), v]));
  }

  async fetch(request: Request): Promise<Response> {
    if (this.env.FUSO) relogio.fuso = this.env.FUSO;
    const { pathname, searchParams } = new URL(request.url);
    const vagaMcp = pathname.match(/^\/mcp\/j([1-4])$/); // conector de uma vaga: /mcp/j1 … /mcp/j4
    if (vagaMcp) return this.atenderMcp(request, Number(vagaMcp[1]) - 1);
    switch (pathname) {
      case '/mcp': return this.atenderMcp(request);
      case '/estado':
        if (request.method === 'GET') return this.lerParaMesa(searchParams);
        if (request.method === 'PUT') return this.gravarDaMesa(request);
        return json({ erro: 'Método não permitido.' }, 405, { allow: 'GET, PUT' });
      case '/eventos':
        if (request.method !== 'GET') return json({ erro: 'Método não permitido.' }, 405, { allow: 'GET' });
        return this.abrirEventos();
      case '/ws':
        if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ erro: 'Este endereço só aceita WebSocket.' }, 426, { upgrade: 'websocket' });
        return this.abrirWebSocket();
      case '/apagar':
        if (request.method !== 'DELETE') return json({ erro: 'Método não permitido.' }, 405, { allow: 'DELETE' });
        await this.apagar();
        return json({ ok: true });
      default: return json({ erro: 'Não encontrado.' }, 404);
    }
  }

  /* ---------- Gravação e avisos ---------- */

  // Grava estado, revisão e as cartas novas; renova o prazo de 30 dias sem uso.
  private async persistir(novas: Cartas = {}) {
    const idsNovos = Object.keys(novas);
    const lote: Record<string, unknown> = { meta: this.meta, estado: this.estado, anteriores: this.anteriores };
    // o armazenamento aceita até 128 chaves por gravação
    const primeiros = idsNovos.slice(0, 120);
    for (const id of primeiros) lote['c:' + id] = novas[id];
    await this.ctx.storage.put(lote);
    for (let i = 120; i < idsNovos.length; i += 120) {
      await this.ctx.storage.put(Object.fromEntries(idsNovos.slice(i, i + 120).map(id => ['c:' + id, novas[id]])));
    }
    await this.ctx.storage.setAlarm(Date.now() + TRINTA_DIAS);
  }

  // Avisa todas as mesas conectadas. getWebSockets() devolve também as que se conectaram antes de o objeto dormir.
  private avisar(autor: string) {
    const dados = JSON.stringify({ revisao: this.meta.revisao, autor });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(dados); } catch { /* conexão que já caiu: a mesa reconecta sozinha */ }
    }
    const msg = codificar.encode(`event: estado\ndata: ${dados}\n\n`);
    for (const c of this.clientes) c.escritor.write(msg).catch(() => this.remover(c));
  }

  private remover(c: Cliente) {
    if (!this.clientes.delete(c)) return;
    clearInterval(c.relogio); clearTimeout(c.limite);
    c.escritor.close().catch(() => {});
  }

  private async apagar() {
    for (const c of [...this.clientes]) this.remover(c);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(1000, 'partida apagada'); } catch { /* já estava fechada */ }
    }
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    this.meta = { revisao: 0, criadaEm: 0, atualizadoEm: 0 };
    this.estado = null; this.cartas = null; this.anteriores = [];
  }

  // Passados 30 dias sem uso, a partida é apagada (o plano grátis tem limite de armazenamento).
  async alarm() {
    if (Date.now() - this.meta.atualizadoEm >= TRINTA_DIAS - 60_000) await this.apagar();
    else await this.ctx.storage.setAlarm(this.meta.atualizadoEm + TRINTA_DIAS);
  }

  /* ---------- API da mesa ---------- */

  private async lerParaMesa(p: URLSearchParams): Promise<Response> {
    if (!this.estado) return json({ erro: 'Partida ainda não criada.', vazia: true, revisao: 0 }, 404);
    const desde = p.get('desde');
    // "?desde=N": se nada mudou, responde curtinho (usado quando a mesa precisa fazer polling)
    if (desde !== null && Number(desde) === this.meta.revisao) return json({ igual: true, revisao: this.meta.revisao });
    // as cartas vêm antes, para revisão e estado serem lidos juntos, sem nada no meio
    const extra = p.get('cache') === '1' ? { cartas: await this.carregarCartas() } : {};
    return json({ revisao: this.meta.revisao, estado: this.estado, ...extra });
  }

  private async gravarDaMesa(request: Request): Promise<Response> {
    const declarado = Number(request.headers.get('content-length') || 0);
    if (declarado > MAX_CORPO) return json({ erro: 'Corpo grande demais.' }, 413);
    const texto = await request.text();
    if (texto.length > MAX_CORPO) return json({ erro: 'Corpo grande demais.' }, 413);
    let corpo: { base?: unknown; estado?: unknown; cartas?: unknown; autor?: unknown; substituirCartas?: unknown };
    try { corpo = JSON.parse(texto); } catch { return json({ erro: 'JSON inválido.' }, 400); }
    if (!corpo || typeof corpo !== 'object') return json({ erro: 'JSON inválido.' }, 400);
    if (!Number.isInteger(corpo.base) || (corpo.base as number) < 0) return json({ erro: 'Informe "base": a revisão que a mesa conhece (0 para partida nova).' }, 400);
    const problema = validarEstado(corpo.estado);
    if (problema) return json({ erro: `Estado inválido: ${problema}.` }, 400);

    // "Nova partida" precisa saber quais cartas estão guardadas. Lê antes de conferir a revisão, para não
    // haver espera entre a conferência e a gravação.
    const guardadas = corpo.substituirCartas === true ? await this.carregarCartas() : null;

    // Controle de versão: se alguém (o Claude, ou outro aparelho) gravou depois da última
    // leitura da mesa, a gravação é recusada e a mesa recebe o estado mais novo.
    if (corpo.base !== this.meta.revisao) {
      return json({ erro: 'conflito', revisao: this.meta.revisao, estado: this.estado }, 409);
    }
    const novas = filtrarCartas(corpo.cartas);
    if (guardadas) {
      // "Nova partida": a mesa manda só as cartas em uso e as outras saem do armazenamento
      const antigas = Object.keys(guardadas).filter(id => !(id in novas));
      for (let i = 0; i < antigas.length; i += 120) await this.ctx.storage.delete(antigas.slice(i, i + 120).map(id => 'c:' + id));
      this.cartas = {};
    }
    // se as cartas ainda não foram lidas nesta acordada, basta gravar as novas: a leitura já as traz
    if (this.cartas) Object.assign(this.cartas, novas);
    const novo = corpo.estado as Estado;
    // a jogada da pessoa também vira um passo que a IA pode desfazer; fora do jogo (preparação, partida nova) recomeça do zero
    if (this.estado && this.estado.fase === 'jogo' && novo.fase === 'jogo') {
      if (mudou(this.estado, novo)) this.anteriores = [...this.anteriores, passoDe(this.estado)].slice(-MAX_DESFAZER);
    } else this.anteriores = [];
    this.estado = novo;
    const agora = Date.now();
    this.meta = { revisao: this.meta.revisao + 1, criadaEm: this.meta.criadaEm || agora, atualizadoEm: agora };
    await this.persistir(novas);
    const autor = typeof corpo.autor === 'string' ? corpo.autor.slice(0, 20) : 'mesa';
    this.avisar(autor);
    return json({ ok: true, revisao: this.meta.revisao });
  }

  // Avisos em tempo real: a mesa recebe { revisao, autor } a cada nova revisão e então busca o estado.
  // acceptWebSocket (e não ws.accept()) é o que deixa o objeto dormir com a mesa conectada.
  private abrirWebSocket(): Response {
    const { 0: daMesa, 1: doServidor } = new WebSocketPair();
    this.ctx.acceptWebSocket(doServidor);
    // primeira mensagem: a revisão atual, para a mesa perceber o que perdeu enquanto reconectava
    doServidor.send(JSON.stringify({ revisao: this.meta.revisao, autor: 'servidor' }));
    return new Response(null, { status: 101, webSocket: daMesa });
  }

  // A mesa só ouve por aqui (as jogadas vão pelo PUT). O "ping" nem chega: é respondido sem acordar o objeto.
  webSocketMessage() {}
  // responde ao fechamento, para a conexão terminar limpa dos dois lados
  webSocketClose(ws: WebSocket) { try { ws.close(); } catch { /* já estava fechada */ } }
  webSocketError(ws: WebSocket) { try { ws.close(); } catch { /* já estava fechada */ } }

  // LEGADO (SSE): mantido só para quem ainda está com a página antiga aberta. O relógio e o limite
  // abaixo impedem o objeto de dormir enquanto essa página estiver conectada; a página nova não usa isto.
  private abrirEventos(): Response {
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const escritor = writable.getWriter();
    const cliente: Cliente = {
      escritor,
      relogio: setInterval(() => escritor.write(codificar.encode(': ping\n\n')).catch(() => this.remover(cliente)), SSE_PING_MS),
      limite: setTimeout(() => this.remover(cliente), SSE_MAX_MS)
    };
    this.clientes.add(cliente);
    escritor.closed.catch(() => {}).finally(() => this.remover(cliente));
    // primeira mensagem: a revisão atual, para a mesa perceber o que perdeu enquanto reconectava
    escritor.write(codificar.encode(`retry: 3000\n\nevent: estado\ndata: ${JSON.stringify({ revisao: this.meta.revisao, autor: 'servidor' })}\n\n`)).catch(() => this.remover(cliente));
    return new Response(readable, {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }
    });
  }

  /* ---------- MCP ---------- */

  private api(vaga?: number): ApiPartida {
    return {
      ler: async () => {
        const cartas = await this.carregarCartas();
        return { estado: this.estado, cartas, revisao: this.meta.revisao };
      },
      mutar: async <T>(fn: (m: Mesa, revisao: number) => T): Promise<T> => {
        const cartas = await this.carregarCartas(); // antes de ler o estado: daqui até gravar não há espera
        if (!this.estado) throw new ErroJogo('A partida ainda não foi criada na mesa. Peça para a pessoa tocar em "Criar partida online" na Mesa Commander.');
        // trabalha numa cópia: se a jogada der erro, o estado verdadeiro não muda
        const rascunho = structuredClone(this.estado);
        const resultado = fn({ estado: rascunho, cartas }, this.meta.revisao + 1);
        // só um recado não é jogada a desfazer
        if (mudou(this.estado, rascunho)) this.anteriores = [...this.anteriores, passoDe(this.estado)].slice(-MAX_DESFAZER);
        this.estado = rascunho;
        const agora = Date.now();
        this.meta = { ...this.meta, revisao: this.meta.revisao + 1, atualizadoEm: agora };
        await this.persistir();
        this.avisar('claude');
        return resultado;
      },
      desfazer: async ({ passos, ate }) => {
        const cartas = await this.carregarCartas();
        const atual = this.estado;
        if (!atual || !this.anteriores.length) throw new ErroJogo('Não há nada para desfazer.');
        const seqAtual = atual.seq ?? 0;
        let n = Math.min(passos ?? 1, this.anteriores.length);
        if (ate) {
          // volta até o estado de ANTES da linha mais recente do histórico que contém o texto
          const k = atual.log.findIndex(l => l.toLowerCase().includes(ate.toLowerCase()));
          if (k < 0) throw new ErroJogo('Não achei essa linha no histórico recente. Copie um trecho de uma linha de desdeSuaUltimaJogada.');
          const limite = seqAtual - k - 1;
          let i = this.anteriores.length - 1;
          while (i >= 0 && this.anteriores[i].seq > limite) i--;
          if (i < 0) throw new ErroJogo(`Não dá para voltar até essa linha: só guardo os últimos ${MAX_DESFAZER} passos.`);
          n = this.anteriores.length - i;
        }
        const alvo = this.anteriores[this.anteriores.length - n];
        const saiu = atual.log.slice(0, Math.max(0, Math.min(seqAtual - alvo.seq, atual.log.length))).map(l => l.replace(/^\d\d:\d\d · /, '')).reverse();
        this.anteriores = this.anteriores.slice(0, this.anteriores.length - n);
        this.estado = {
          ...alvo.e, seq: seqAtual, log: [...atual.log], mensagens: atual.mensagens,
          jogadores: alvo.e.jogadores.map((j, i) => ({ ...atual.jogadores[i], ...j }))
        };
        registrar(this.estado, criarAtor(this.estado, vaga).autor, `desfez ${n} passo(s)`);
        this.meta = { ...this.meta, revisao: this.meta.revisao + 1, atualizadoEm: Date.now() };
        await this.persistir();
        this.avisar('claude');
        const lista = saiu.length ? `Saíram do jogo (estas linhas do histórico foram desfeitas):\n${saiu.map(l => '- ' + l).join('\n')}` : 'Não consegui listar as linhas desfeitas: confira com ver_mesa.';
        return `Desfeito: ${n} passo(s). Confira se voltou até onde queria.\n${lista}\n[mesa] ` + resumoMesa({ estado: this.estado, cartas }, indiceDaIA(this.estado, vaga), this.meta.revisao);
      }
    };
  }

  // Transporte "Streamable HTTP" sem sessão: cada POST é independente e responde em JSON.
  private async atenderMcp(request: Request, vaga?: number): Promise<Response> {
    if (request.method !== 'POST') {
      // sem sessões nem fluxo de servidor: o MCP permite responder 405 a GET e DELETE
      return json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST neste endereço.' }, id: null }, 405, { allow: 'POST' });
    }
    const servidor = criarServidorMcp(this.api(vaga), vaga);
    const transporte = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await servidor.connect(transporte);
    try {
      return await transporte.handleRequest(request);
    } finally {
      this.ctx.waitUntil(servidor.close().catch(() => {}));
    }
  }
}
