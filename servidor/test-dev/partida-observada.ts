// O mesmo Worker, com uma partida que revela o número da instância. O número nasce no construtor:
// se mudou, o objeto dormiu (saiu da memória) e acordou de novo. Só para teste: nunca é publicado.
import worker, { Partida as PartidaReal } from '../src/index';
import type { Env } from '../src/tipos';

export class Partida extends PartidaReal {
  private instancia = crypto.randomUUID();
  async fetch(request: Request): Promise<Response> {
    const r = await super.fetch(request);
    // na resposta 101 não dá para mexer: ela carrega a conexão
    if (r.webSocket) return r;
    const h = new Headers(r.headers); h.set('x-instancia', this.instancia);
    return new Response(r.body, { status: r.status, headers: h });
  }
}
export default { fetch: (r: Request, env: Env) => worker.fetch(r, env) };
