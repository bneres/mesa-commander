// Tipos do estado da partida. O formato é o mesmo que a mesa (mesa-commander.html)
// já guarda no localStorage; campos novos (etapa, pilha, mensagens) são opcionais,
// então uma mesa antiga continua lendo o estado sem problema.

export type ZonaNome = 'grimorio' | 'mao' | 'campo' | 'cemiterio' | 'exilio' | 'comando';

// Ficha (token). Nome, P/R e cor sempre existem; tipo, texto, imagem e link vêm do Scryfall
// quando a ficha foi achada lá (é o que deixa a IA e a pessoa lerem "Treasure", "Food", "Soldier"...).
export interface Ficha {
  nome: string;
  pt: string;
  cor: string;
  tipo?: string;
  texto?: string;
  img?: string;
  imgP?: string;
  link?: string;
  // face de trás, quando a ficha tem duas faces (Incubator // Phyrexian)
  verso?: { nome: string; tipo?: string; texto?: string; pt?: string; img?: string; imgP?: string };
}

// Uma carta (ou ficha) em alguma zona.
export interface Inst {
  uid: string;
  carta: string | null; // id do Scryfall; null nas fichas
  ficha?: Ficha;
  virada: boolean;
  cont: Record<string, number>; // marcadores
  verso?: boolean; // face de trás de carta de duas faces
  imposto?: number; // vezes que o comandante foi conjurado
  revelada?: boolean; // carta da mão mostrada ao oponente
  atacando?: boolean; // declarada como atacante (vale só durante o combate)
  atacaJ?: number; // índice do jogador atacado; sem ele (1x1, partidas antigas) vale o oponente
  bloqueia?: string; // uid do atacante que esta carta bloqueia
  anexa?: string; // uid da permanente a que esta está anexada (equipamento, aura...)
  donoOriginal?: number; // índice do dono quando outro jogador a controla (Control Magic, Donate...)
  nota?: string; // escolha feita ao entrar ("Windcrag Siege: Mardu"), em destaque na carta
  ptBase?: string; // P/R base informado à mão ("3/3"), no lugar do impresso
  ptMod?: string; // modificador de P/R ("+2/+2"), somado ao base e aos marcadores +1/+1
}

// Carta que está na pilha (esperando para resolver).
export interface ItemPilha extends Inst {
  dono: number; // índice do jogador dono da carta
  alvo?: string; // texto do alvo, se houver
}

export interface Jogador {
  id: string;
  nome: string;
  maoOculta: boolean;
  controle: 'humano' | 'ia';
  via?: 'api' | 'conector'; // por onde a IA joga: chave da API (na página) ou conector; partidas antigas não têm
  lista: string;
  itens: unknown[];
  comandantes: string[];
  naoEncontradas: string[];
  vida: number;
  veneno: number;
  radiacao?: number; // marcadores de radiação
  mulligans?: number; // quantos mulligans a pessoa fez
  anel?: number; // quantas vezes o Anel tentou o jogador (0 a 4)
  bencao?: boolean; // bênção da cidade (city's blessing)
  danoCmd: Record<string, number>; // "indiceDoDono:idDaCarta" -> dano recebido
  maoQtd: number;
  zonas: Record<ZonaNome, Inst[]>;
}

export interface Mensagem {
  autor: string;
  texto: string;
  hora: string; // HH:MM no fuso da partida
  em: number; // milissegundos desde 1970
}

// Votação (will of the council, council's dilemma, secret council). Na pública cada um vota na
// ordem dos turnos, a partir de quem pediu, e todos veem os votos; na secreta cada um vota quando
// quiser e os votos só aparecem quando o último votar. Depois de terminar, fica na mesa até alguém
// fechar ou pedir outra.
export interface Votacao {
  id?: string; // muda a cada votação (a mesa usa para chamar cada IA uma vez só)
  titulo: string; // a carta ou o efeito
  opcoes: string[];
  secreta: boolean;
  de: number; // quem pediu (o controlador da carta)
  ordem: number[]; // quem vota, na ordem
  extras?: Record<string, number>; // votos a mais: índice do jogador -> quantidade
  votos: Array<{ ji: number; opcao: number }>; // na ordem em que foram dados (opcao = índice em opcoes)
}

export interface Estado {
  versao: 1;
  fase: 'preparacao' | 'jogo';
  formato?: 'standard'; // sem o campo é Commander
  turno: number;
  vez: number;
  log: string[];
  seq?: number; // quantas linhas já entraram no log (não diminui; o log guarda só as últimas 200)
  jogadores: Jogador[];
  monarca?: number | null; // índice do jogador que é o monarca (só existe um)
  etapa?: string | null; // etapa do turno (ver ETAPAS em logica.ts)
  pilha?: ItemPilha[];
  mensagens?: Mensagem[];
  decisaoMao?: Array<'pendente' | 'ficou'>; // etapa de mulligan: uma decisão por jogador
  // `de` passou a vez e espera `para` responder; `fila` são os que respondem depois dele, na ordem
  prioridade?: { de: number; para: number; fila?: number[] } | null;
  votacao?: Votacao | null;
}

// Dados de uma carta do Scryfall, no formato enxuto da mesa.
export interface CartaInfo {
  id: string;
  nome: string;
  tipo: string;
  custo: string;
  texto: string;
  pt: string;
  img?: string;
  imgP?: string;
  imgVerso?: string;
  lendaria?: boolean;
  podeComandar?: boolean;
  lealdade?: number | null; // lealdade inicial de planeswalker (campo loyalty do Scryfall)
  link?: string;
}

export type Cartas = Record<string, CartaInfo>;

// O que as jogadas enxergam e alteram.
export interface Mesa {
  estado: Estado;
  cartas: Cartas;
}

// Quem está agindo (o jogador controlado pelo Claude).
export interface Ator {
  ji: number; // índice do jogador
  autor: string; // texto que vai no histórico, ex.: "Claude (conector)"
}

export interface Env {
  PARTIDA: DurableObjectNamespace;
  FUSO?: string;
  ORIGEM_PERMITIDA?: string;
}
