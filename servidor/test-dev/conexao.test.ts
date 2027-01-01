// Conexão da mesa com o servidor (mesa-commander.html), com WebSocket e relógio de mentira:
// reconexão com espera crescente, volta com busca do estado, aba escondida e consulta reserva.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const html = readFileSync(new URL('../../mesa-commander.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const de = html.indexOf('async function enviar() {'), ate = html.indexOf('function desligarOnline()');
if (de < 0 || ate < 0) throw new Error('trecho da conexão não achado');
const codigo = html.slice(de, ate);
const linhaSync = html.match(/^const sync = .*$/m)![0];

class WsFalso {
  static todos: WsFalso[] = [];
  readyState = 0; enviados: string[] = [];
  onmessage?: (e: { data: string }) => void; onclose?: () => void; onerror?: () => void;
  constructor(public url: string) { WsFalso.todos.push(this); }
  send(m: string) { this.enviados.push(m); }
  close() { this.readyState = 3; }
  receber(m: unknown) { this.readyState = 1; this.onmessage?.({ data: typeof m === 'string' ? m : JSON.stringify(m) }); }
  cair() { this.readyState = 3; this.onerror?.(); this.onclose?.(); }
}
const ultimo = () => WsFalso.todos.at(-1)!;

function mesa() {
  const servidor = { revisao: 5, falhar: false, buscas: 0, aoGravar: () => {} };
  const ouvintes: Record<string, () => void> = {};
  const doc = { hidden: false, addEventListener: (n: string, f: () => void) => { ouvintes[n] = f; } };
  const ctx: any = {
    WebSocket: WsFalso, document: doc, console,
    window: { addEventListener: (n: string, f: () => void) => { ouvintes[n] = f; } },
    setTimeout: (...a: [() => void, number]) => setTimeout(...a), clearTimeout: (t: any) => clearTimeout(t),
    setInterval: (...a: [() => void, number]) => setInterval(...a), clearInterval: (t: any) => clearInterval(t)
  };
  ctx.pedir = async (_c: string, init: any = {}) => {
    if (servidor.falhar) throw new Error('sem rede');
    if (init.method === 'PUT') { servidor.revisao++; const r = servidor.revisao; servidor.aoGravar(); return { ok: true, status: 200, json: async () => ({ ok: true, revisao: r }) }; }
    servidor.buscas++;
    const r = servidor.revisao;
    return { ok: true, status: 200, json: async () => ({ revisao: r, ...(r === ctx.cfg().revisao ? { igual: true } : { estado: { fase: 'jogo', vez: 0, jogadores: [] } }) }) };
  };
  vm.createContext(ctx);
  vm.runInContext(`
    let cfgSrv = { url: 'https://srv', segredo: 'x', revisao: 5, sujo: false };
    let estado = { fase: 'jogo', vez: 0, jogadores: [] }; const cache = { cartas: {} }; const ia = {};
    ${linhaSync}
    const urlApi = c => 'https://srv/api/x/' + c;
    const definirStatus = s => { sync.status = s; }, salvarCfgSrv = () => {}, mostrarAviso = () => {}, agendarEnvio = () => {};
    const idsEmUso = () => [], cartasDoEstado = () => [], cartasQueFaltam = async () => null, guardarBase = () => {}, juntarPreparacao = () => null, entrouAs = () => '', idPorNome = () => null, mesaGrande = () => false, J = () => null, seguirParaProximaIA = () => {};
    const aplicarRemoto = (e, r) => { estado = e; cfgSrv.revisao = r; };
    ${codigo}
    this.cfg = () => cfgSrv; this.api = { sync, iniciarCanais, enviar, esperaReconexao };
    sync.ativo = true;`, ctx);
  return { ...ctx.api, cfg: ctx.cfg, servidor, doc, disparar: (n: string) => ouvintes[n]() } as any;
}

beforeEach(() => { vi.useFakeTimers(); WsFalso.todos = []; });
afterEach(() => { vi.useRealTimers(); });
const passar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('conexão da mesa', () => {
  it('busca o estado na hora do aviso, e parada não faz nenhum pedido', async () => {
    const m = mesa(); m.iniciarCanais();
    expect(ultimo().url).toBe('wss://srv/api/x/ws');
    ultimo().receber({ revisao: 5, autor: 'servidor' });
    expect(m.servidor.buscas).toBe(0);
    m.servidor.revisao = 6; ultimo().receber({ revisao: 6, autor: 'claude' });
    await passar(0);
    expect([m.servidor.buscas, m.cfg().revisao, m.sync.status]).toEqual([1, 6, 'conectado']);
    // 10 minutos parada: só pings, na mesma conexão
    for (let i = 0; i < 20; i++) { await passar(30000); ultimo().receber('pong'); }
    expect([WsFalso.todos.length, m.servidor.buscas]).toEqual([1, 1]);
    expect(new Set(ultimo().enviados)).toEqual(new Set(['ping']));
  });

  it('caiu: espera cada vez mais, até 1 minuto', async () => {
    const m = mesa();
    for (let n = 0; n < 12; n++) {
      const alvo = Math.min(60000, 1000 * 2 ** n);
      for (let i = 0; i < 20; i++) { const e = m.esperaReconexao(n); expect(e).toBeGreaterThanOrEqual(alvo * 0.75); expect(e).toBeLessThanOrEqual(alvo); }
    }
    m.iniciarCanais();
    for (const espera of [1000, 2000, 4000, 8000]) {
      const antes = WsFalso.todos.length; ultimo().cair();
      await passar(espera * 0.7); expect(WsFalso.todos.length).toBe(antes);
      await passar(espera * 0.31); expect(WsFalso.todos.length).toBe(antes + 1); // uma tentativa só, apesar de error + close
    }
  });

  it('ao voltar, busca o que perdeu e a espera recomeça curta', async () => {
    const m = mesa(); m.iniciarCanais();
    ultimo().receber({ revisao: 5 });
    ultimo().cair(); await passar(1000);
    ultimo().cair(); await passar(2000);
    m.servidor.revisao = 9; ultimo().receber({ revisao: 9, autor: 'servidor' });
    await passar(0);
    expect(m.cfg().revisao).toBe(9);
    const antes = WsFalso.todos.length; ultimo().cair(); await passar(1000);
    expect(WsFalso.todos.length).toBe(antes + 1);
  });

  it('conexão morta sem aviso (sem resposta ao ping) é trocada', async () => {
    const m = mesa(); m.iniciarCanais();
    ultimo().receber({ revisao: 5 });
    await passar(30000); expect(ultimo().enviados).toEqual(['ping']);
    await passar(31000); expect(WsFalso.todos.length).toBe(2);
  });

  it('aba escondida desconecta e não tenta voltar; visível de novo, conecta e busca', async () => {
    const m = mesa(); m.iniciarCanais();
    const primeira = ultimo(); primeira.receber({ revisao: 5 });
    m.doc.hidden = true; m.disparar('visibilitychange');
    expect(primeira.readyState).toBe(3);
    primeira.onclose!();
    await passar(600000);
    expect([WsFalso.todos.length, m.servidor.buscas]).toEqual([1, 0]);
    m.servidor.revisao = 7; m.doc.hidden = false; m.disparar('visibilitychange');
    await passar(0);
    expect([WsFalso.todos.length, m.cfg().revisao]).toEqual([2, 7]);
  });

  it('rede que bloqueia WebSocket: consulta a cada 30 s e para quando a conexão volta', async () => {
    const m = mesa(); m.iniciarCanais();
    for (const e of [1000, 2000, 4000]) { ultimo().cair(); await passar(e); }
    const base = m.servidor.buscas;
    await passar(300000);
    expect(m.servidor.buscas - base).toBeLessThanOrEqual(12);
    expect(m.servidor.buscas - base).toBeGreaterThanOrEqual(8);
    while (ultimo().readyState === 3) await passar(1000); // espera a próxima tentativa de conexão
    ultimo().receber({ revisao: 5 });
    const parou = m.servidor.buscas;
    for (let i = 0; i < 5; i++) { await passar(30000); ultimo().receber('pong'); }
    expect(m.servidor.buscas).toBe(parou);
  });

  it('aviso que chega durante o envio não se perde', async () => {
    const m = mesa(); m.iniciarCanais(); ultimo().receber({ revisao: 5 });
    // a mesa grava a 6 e, antes de a resposta chegar, a IA já jogou a 7
    m.servidor.aoGravar = () => { m.servidor.revisao = 7; ultimo().receber({ revisao: 7, autor: 'claude' }); };
    m.cfg().sujo = true; await m.enviar(); await passar(0);
    expect(m.cfg().revisao).toBe(7);
  });

  it('aviso chegou mas a busca falhou: tenta de novo sem esperar outro aviso', async () => {
    const m = mesa(); m.iniciarCanais(); ultimo().receber({ revisao: 5 });
    m.servidor.falhar = true; m.servidor.revisao = 6; ultimo().receber({ revisao: 6 });
    await passar(0); expect(m.sync.status).toBe('offline');
    m.servidor.falhar = false; await passar(10000);
    expect([m.cfg().revisao, m.sync.status]).toEqual([6, 'conectado']);
  });
});
