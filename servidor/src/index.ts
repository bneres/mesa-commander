// Porta de entrada do Worker. Só roteia: confere o segredo da partida no endereço e
// repassa o pedido ao Durable Object daquela partida. Sem segredo válido, nada é lido
// nem gravado (o Durable Object nem é acordado).
//
//   POST   /mcp/<segredo>                  conector MCP (claude.ai, ChatGPT): joga com a IA marcada "pelo conector"
//   POST   /mcp/<segredo>/j1 … /j4         conector de uma vaga só (IA x IA: um endereço para cada IA)
//   GET    /api/<segredo>/estado           estado da partida (?desde=N&cache=1)
//   PUT    /api/<segredo>/estado           grava o estado da mesa (com controle de revisão)
//   GET    /api/<segredo>/ws               avisos em tempo real (WebSocket; deixa a partida dormir)
//   GET    /api/<segredo>/eventos          avisos pelo caminho antigo (SSE), para páginas desatualizadas
//   DELETE /api/<segredo>                  apaga a partida

import type { Env } from './tipos';
export { Partida } from './partida';

// 32 a 128 caracteres de URL segura. A mesa gera 43 (256 bits aleatórios).
const SEGREDO_VALIDO = /^[A-Za-z0-9_-]{32,128}$/;

function cabecalhosCors(request: Request, env: Env): Record<string, string> {
  const permitida = (env.ORIGEM_PERMITIDA ?? '*').trim();
  const origem = request.headers.get('origin');
  const h: Record<string, string> = { vary: 'Origin' };
  if (permitida === '*') h['access-control-allow-origin'] = '*';
  else if (origem && permitida.split(',').map(s => s.trim()).includes(origem)) h['access-control-allow-origin'] = origem;
  h['access-control-allow-methods'] = 'GET, PUT, DELETE, OPTIONS';
  h['access-control-allow-headers'] = 'content-type';
  h['access-control-max-age'] = '86400';
  return h;
}

function resposta(corpo: unknown, status: number, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(corpo), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra }
  });
}

// O nome do Durable Object é o hash do segredo: o segredo em si não fica guardado em lugar nenhum.
async function nomeDaPartida(segredo: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(segredo));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = cabecalhosCors(request, env);
    const com = (r: Response) => { const h = new Headers(r.headers); for (const [k, v] of Object.entries(cors)) h.set(k, v); return new Response(r.body, { status: r.status, headers: h }); };

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/' || url.pathname === '/saude') {
      return com(resposta({ servico: 'mesa-commander', ok: true, mensagem: 'Servidor da Mesa Commander no ar. Use o endereço do conector com o segredo da sua partida.' }, 200));
    }

    // /mcp/<segredo>  ou  /api/<segredo>[/subcaminho]
    const m = url.pathname.match(/^\/(mcp|api)(?:\/([^/]*))?(\/.*)?$/);
    if (!m) return com(resposta({ erro: 'Não encontrado.' }, 404));
    const [, tipo, segredo, resto = ''] = m;
    if (!segredo) return com(resposta({ erro: 'Faltou o segredo da partida no endereço (ex.: /mcp/<segredo>).' }, 401));
    if (!SEGREDO_VALIDO.test(segredo)) return com(resposta({ erro: 'Segredo da partida inválido.' }, 404));

    let destino: string;
    if (tipo === 'mcp') {
      const vaga = resto.match(/^\/j([1-4])\/?$/);
      if (vaga) destino = `/mcp/j${vaga[1]}`;
      else if (resto && resto !== '/') return com(resposta({ erro: 'Não encontrado.' }, 404));
      else destino = '/mcp';
    } else if (resto === '/estado' || resto === '/eventos' || resto === '/ws') destino = resto;
    else if ((resto === '' || resto === '/') && request.method === 'DELETE') destino = '/apagar';
    else return com(resposta({ erro: 'Não encontrado.' }, 404));

    // WebSocket não passa pelo CORS do navegador: com ORIGEM_PERMITIDA restrita, a conferência é aqui
    if (destino === '/ws' && request.headers.get('origin') && !cors['access-control-allow-origin']) {
      return com(resposta({ erro: 'Origem não permitida.' }, 403));
    }

    const stub = env.PARTIDA.get(env.PARTIDA.idFromName(await nomeDaPartida(segredo)));
    // o segredo não segue para o Durable Object: só o caminho interno
    const interno = new Request(new URL(destino + url.search, 'https://partida.interno').toString(), request);
    const r = await stub.fetch(interno);
    // a resposta 101 carrega a conexão WebSocket: tem de seguir como veio
    return r.webSocket ? r : com(r);
  }
} satisfies ExportedHandler<Env>;
