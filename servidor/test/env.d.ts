// Dá ao "cloudflare:test" o tipo do nosso Env (SELF, env.PARTIDA...)
import type { Env } from '../src/tipos';
declare module 'cloudflare:test' {
  interface ProvidedEnv extends Env {}
}
