# Servidor da Mesa Commander (conector MCP para o claude.ai)

Este servidor deixa o Claude (no claude.ai) jogar Magic contra você na Mesa Commander: ele lê a mesa, joga as cartas dele e escreve no painel, e a mesa se atualiza sozinha na sua tela.

Ele roda na **Cloudflare, no plano grátis**: um Worker (TypeScript) com um Durable Object que guarda cada partida. Não há nenhuma chave da Anthropic no servidor. O Claude joga pela sua assinatura do claude.ai, e o jogo por chave de API que já existia na mesa continua funcionando.

```
Mesa (navegador) ──PUT/GET/eventos──►  Worker + Durable Object  ◄──MCP (/mcp/<segredo>)──  claude.ai
```

## Menos chamadas, menos tokens

Cada jogada devolve uma linha `[mesa]` (vida, mãos, pilha e revisão), então o Claude quase não precisa chamar `ver_mesa`; `ver_mesa` aceita `desde=<revisão>` e, se nada mudou, responde com poucas palavras; e `executar_acoes` junta várias jogadas numa requisição só.

## Passo a passo

### 1. Criar a conta na Cloudflare

1. Acesse <https://dash.cloudflare.com/sign-up>, crie a conta (grátis) e confirme o e-mail.
2. Não precisa cadastrar cartão nem contratar nada. O plano grátis basta.

### 2. Instalar as ferramentas

Você precisa do [Node.js](https://nodejs.org) (versão 18 ou mais nova). Confira com `node -v`.

```bash
cd servidor
npm install
```

O `npm install` pode mostrar um aviso de pacote "deprecated" (o pacote de testes da Cloudflare foi renomeado). É só um aviso.

### 3. Entrar na Cloudflare e publicar

```bash
npx wrangler login     # abre o navegador para você autorizar
npx wrangler deploy    # publica o servidor
```

Na primeira publicação, o Wrangler pode pedir para você escolher um nome de subdomínio `workers.dev` (por exemplo, `seunome`). Ao terminar, ele mostra o endereço do seu servidor:

```
https://mesa-commander.seunome.workers.dev
```

Confira abrindo esse endereço no navegador: deve aparecer `"ok": true`. Guarde esse endereço.

### 4. Criar a partida na mesa

1. Abra a Mesa Commander e, na tela de preparação, ache o cartão **Partida online (opcional)**.
2. Em **Servidor da partida**, cole o endereço do passo 3.
3. Toque em **Criar partida online**. A mesa gera um segredo longo e aleatório (256 bits) e mostra o **endereço do conector**, assim:
   `https://mesa-commander.seunome.workers.dev/mcp/<segredo>`
4. Toque em **Copiar endereço**.
5. No jogador do Claude, em **Quem controla**, escolha **Claude (IA…)**. Carregue os decks e comece a partida normalmente.

Depois de criada, o botão **Online** no topo mostra o estado da ligação (`Online ✓` quando está sincronizando) e abre de novo o endereço do conector.

### 5. Adicionar o conector no claude.ai

1. No claude.ai, abra **Configurações → Conectores → Adicionar conector personalizado**.
2. Dê um nome (por exemplo, *Mesa Commander*), cole o endereço com o segredo e confirme. Não há login: o segredo no endereço é a proteção.
3. Numa conversa nova, ative o conector (menu de ferramentas da conversa) e escreva, por exemplo:
   > Vamos jogar Magic na Mesa Commander. Você joga como o Claude. Comece com ver_mesa.

A disponibilidade de conectores personalizados depende do seu plano do claude.ai. Se a opção não aparecer em Configurações, confira a página de ajuda de conectores do claude.ai.

### 6. Jogar

- O Claude **não recebe aviso** quando é a vez dele: você precisa falar com ele no chat do claude.ai ("sua vez", "ataquei com a Dina, você bloqueia?"). Ele joga pelas ferramentas e a mesa mostra tudo na hora.
- O que ele escreve com a ferramenta `mensagem` aparece no painel da mesa. Todas as jogadas dele entram no **Histórico** com horário e o nome dele (por exemplo, `14:08 · T3 · Claude (conector): jogou Lightning Bolt…`).
- A mágica que o Claude joga fica na **Pilha**, entre as duas mesas, com o alvo. Para resolver, toque em **Campo**, **Cemitério**, **Exílio** ou **Mão**. Você também pode mandar uma carta sua para a pilha pelo detalhe da carta.
- Toda jogada dele pode ser desfeita com **Desfazer**.
- Se você e o Claude mexerem ao mesmo tempo, a mesa não sobrescreve a jogada dele: ela se atualiza e avisa. Refaça a sua ação se precisar.
- Para jogar em outro aparelho: no outro aparelho, em **Partida online**, cole o endereço do conector em **Entrar na partida**.
- **Desconectar** volta ao modo só local (a partida continua na tela). **Apagar do servidor** remove a partida da Cloudflare.

Não use a IA por chave de API e o conector ao mesmo tempo no mesmo lado da mesa: os dois jogariam juntos.

## Ferramentas que o Claude recebe

| Ferramenta | Para que serve |
|---|---|
| `ver_mesa` | Estado visível para o Claude: vida, campo, cemitério, exílio, comando, pilha, a mão dele, vez e etapa. Do oponente, só a quantidade de cartas na mão e no grimório. |
| `ver_minha_mao` | A mão dele, com o texto completo das cartas. |
| `ver_historico` | O histórico da partida em ordem cronológica (até 200 eventos). `ver_mesa` já traz em `desdeSuaUltimaJogada` o que a pessoa fez desde a última jogada da IA. |
| `ajuda` | O que a IA pode fazer e o que só a pessoa faz na mesa (como o botão Desfazer). |
| `resolver_combate` | Resolve o combate declarado: dano simultâneo em dois passos (primeiro golpe/golpe duplo), atropelar, toque mortífero, vínculo com a vida, indestrutível, dano de comandante e mortes. Lê as palavras-chave do texto das cartas; `habilidades` ajusta por criatura. Usa o P/R mostrado (`definir_pt`). Devolve também os `gatilhos` de dano e morte. |
| `desfazer` | Volta jogadas da IA **e da pessoa**, em ordem (guarda os últimos 40 passos). Sem parâmetros volta 1; `passos` volta N; `ate` volta até antes da linha mais recente do histórico que contém o texto. Responde listando as linhas desfeitas. É assim que a IA responde a um lance que a pessoa já fez (avisando antes no chat). |
| `ler_carta`, `buscar_no_grimorio`, `olhar_topo` | Ler uma carta pública, procurar e olhar o topo do próprio grimório (só quando um efeito mandar). |
| `comprar` | Compra do topo do grimório. |
| `jogar_carta` | Da mão (ou do comandante) para o campo, a pilha (com alvo opcional) ou o cemitério. |
| `mover_carta` | Entre zonas, incluindo topo/fundo do grimório. Do oponente, só cartas no campo ou na pilha. |
| `atacar`, `bloquear` | Combate: `atacar` declara atacantes na vez do Claude (vira, a menos que `virar: false`, e leva o turno ao combate); `bloquear` diz qual atacante uma permanente dele bloqueia (sem `atacante_uid`, deixa de bloquear). `ver_mesa` mostra o campo `combate` (atacantes e `bloqueadaPor`), que inclui o que a pessoa marcou na mesa. As marcas saem ao mudar de etapa, passar a vez ou sair do campo. |
| `virar`, `desvirar` | Vira ou desvira cartas (sem `uids`, desvira todas as dele). |
| `ajustar_vida`, `ajustar_veneno`, `dano_comandante` | Vida, veneno e dano de comandante (21 é derrota). |
| `marcadores` | Marcadores em uma carta (+1/+1, Lealdade, Carga…). |
| `criar_ficha` | Cria fichas pelo nome oficial em inglês (`Treasure`, `Food`, `Clue`, `Soldier`…; nomes comuns em português também servem). O servidor busca a ficha real no Scryfall e ela fica com tipo, texto e imagem, que aparecem na mesa e em `ver_mesa`/`ler_carta`. Se o Scryfall não responder ou não tiver a ficha, ela é criada só com nome, P/R e cor, e a resposta avisa. |
| `status` | Radiação e tentações do Anel (`delta`), bênção da cidade e monarca (`ativo`). `ver_mesa` mostra `radiacao`, `tentacoesDoAnel`, `bencaoDaCidade` e `monarca`. A mesa só registra: os efeitos são feitos com as outras ferramentas. |
| `executar_acoes` | Várias jogadas numa chamada só (`{"ferramenta": "virar", "uids": [...]}`, ...), tudo ou nada. Poupa requisições do Claude. |
| `revelar_ate` | "Revele até achar X" (Jhoira, Nissa, Jace −3...): revela o grimório de cima para baixo até achar `quantidade` cartas do `tipo` (`Creature`, `Land`, `nonland`...), sem passar pela mão. `destino_achadas` e `destino_resto` já levam as cartas aonde o efeito manda. |
| `revelar_carta` | Mostra ao oponente uma carta da sua mão (`revelar: false` esconde). `ver_mesa` mostra `maoRevelada` do oponente. |
| `enviar_para_mesa` | Rouba, reanima ou doa: põe na sua mesa (`para: "eu"`) ou na do oponente (`"oponente"`, ou a vaga na mesa de 3 ou 4) uma permanente do campo, com marcadores e anexos, ou uma carta do cemitério ou exílio de qualquer jogador. |
| `anexar` | Anexa um equipamento ou aura seu a outra permanente do campo (sem `alvo_uid`, desanexa). `ver_mesa` mostra `anexadaA` e `anexos`. |
| `transformar`, `embaralhar` | Cartas e fichas de duas faces (Incubator // Phyrexian) e embaralhar. |
| `mulligan`, `ficar_com_a_mao` | Etapa de mulligan: o primeiro é grátis, os seguintes mandam cartas ao fundo; `ver_mesa` mostra se a pessoa já decidiu (`decisaoDaMao`). |
| `triturar`, `revelar_topo` | Triturar X cartas (topo → cemitério/exílio) e revelar as X do topo escolhendo quais vão para a mão etc. ("revele 5 e coloque 2 na mão"). |
| `resolver_pilha` | Resolve a mágica do topo (ou a do `uid`): permanente vai ao campo, o resto ao cemitério do dono. |
| `anotar`, `definir_pt` | Nota em destaque na carta (escolhas feitas ao entrar) e P/R manual (base e modificador, somados aos marcadores +1/+1). |
| `passar_fase`, `passar_vez` | Etapa do turno (informativa) e passar a vez. `turno` conta o turno de cada jogador (T1, T2, T3...) e a vez nova começa em "desvirar". |
| `passar_prioridade` | Quando a pessoa passa a vez, a mesa espera o Claude responder no fim do turno; esta ferramenta conclui a troca. |
| `iniciar_votacao`, `votar` | Votação pública (em ordem de turno, a partir de quem pediu, com os votos à vista) ou secreta (em qualquer ordem, revelada quando o último votar), com votos a mais por jogador. `ver_mesa` traz `votacao` (na secreta, os votos dos outros aparecem como "(secreto)" até o fim) e o `[pendente]` avisa quando é a vez de votar. |

**Mesa de 3 ou 4 jogadores.** `ver_mesa` traz `oponentes` (lista, na ordem dos turnos) no lugar de `oponente`, cada um com a `vaga` (`j1` a `j4`). Onde a ferramenta pede `quem` ou `para`, vale `"eu"`, a vaga ou o nome; `"oponente"` só é aceito quando resta um. `atacar` recebe `quem` (chame de novo para dividir o ataque), só o jogador atacado pode `bloquear`, e `resolver_combate` devolve `danoAosJogadores`. No fim do turno de uma pessoa, `prioridade.fila` guarda quem ainda pode responder.

`enviar_para_mesa` muda só o **controlador**: a carta guarda o dono (`donoOriginal`) e, ao sair do campo, vai às zonas dele. `mover_carta` e `jogar_carta` também alcançam o cemitério e o exílio dos outros (exilar do cemitério, conjurar uma carta dele); a mão e o grimório continuam ocultos. `jogar_carta` aceita `entra_virada`.
| `mensagem` | Texto curto no painel da mesa. |

**Mão secreta.** As instruções, as descrições das ferramentas e as respostas com cartas ocultas pedem à IA que não cite no chat os nomes das cartas da mão ou do grimório. É um pedido ao modelo, não uma trava: os nomes continuam visíveis nos detalhes da chamada de ferramenta, no chat.

Cada jogada é aplicada numa cópia do estado e só é gravada se for válida: uma jogada recusada (carta que não existe, carta da mão do oponente, passar a vez fora da vez…) não muda nada.

## Segurança

- Cada partida tem um **segredo** de 43 caracteres aleatórios, gerado no seu navegador. O endereço do conector (`/mcp/<segredo>`) e a API da mesa (`/api/<segredo>/…`) só funcionam com ele. Sem segredo ou com segredo inválido, o servidor responde 401/404 e **nada é lido nem gravado**.
- O servidor guarda só um hash do segredo (o nome do Durable Object). O segredo em si não fica no armazenamento.
- **Quem tem o endereço do conector pode ler e mexer na partida.** Não compartilhe. Se vazar, use **Apagar do servidor** e crie outra partida (outro segredo).
- O segredo vive só no `localStorage` do seu navegador, numa entrada separada. Ele não entra no estado da partida nem no código de **Salvar / carregar**.
- O Claude nunca vê a mão nem o grimório do oponente, nem a ordem do próprio grimório.
- O segredo faz parte do endereço, então ferramentas que mostram endereços (como `wrangler tail`) mostram o segredo. O servidor não registra nada por conta própria.
- Partidas sem uso por 30 dias são apagadas automaticamente.
- Por padrão, qualquer página pode chamar a API da mesa (CORS liberado), porque a proteção é o segredo. Para restringir à sua mesa, mude `ORIGEM_PERMITIDA` em `wrangler.toml` para, por exemplo, `https://bneres.github.io` e publique de novo.

## Limites do plano grátis

Valores aproximados do plano grátis na data deste projeto (confira na documentação da Cloudflare, que pode mudar): 100 mil requisições por dia no Worker, 100 mil requisições por dia nos Durable Objects, cota diária de tempo de execução dos Durable Objects e 5 GB de armazenamento.

Cada jogada do Claude e cada gravação da mesa é uma requisição. A mesa mantém uma conexão WebSocket aberta enquanto a aba está visível e **desconecta quando a aba fica escondida**. A partida hiberna depois de uns 10 segundos sem jogadas, mesmo com mesas conectadas, e tempo dormindo não conta na cota de duração (13.000 GB-s por dia no plano grátis, cerca de 29 horas de partida acordada, somando todas). Se a rede não deixar passar WebSocket, a mesa consulta o servidor a cada 30 segundos, então as jogadas demoram mais para aparecer.

**Se você já publicou o servidor antes desta versão**, publique de novo com `npx wrangler deploy`: a mesa nova usa `/ws`, que o servidor antigo não tem (sem ele, ela cai na consulta de 30 em 30 segundos). O endereço do conector e as partidas salvas continuam os mesmos. Publique o servidor antes da página, se você hospeda os dois.

## Testes

```bash
npm test             # 193 testes dentro do workerd (o motor do wrangler dev), com Durable Objects reais
npm run test:dev     # ponta a ponta contra um "wrangler dev" de verdade + testes do JavaScript da mesa (leitura de lista, importação, fichas) com um Scryfall simulado
npm run tipos        # confere os tipos (TypeScript)
```

- `test/logica.test.ts`: as jogadas (regras, visibilidade, imposto de comandante, pilha, histórico).
- `test/mcp.test.ts`: as ferramentas MCP, usando o cliente MCP oficial contra o Worker.
- `test/votacao.test.ts`: votação pública e secreta (ordem, segredo, votos a mais, resultado e as ferramentas pelo conector).
- `test/roubo.test.ts`: usar cartas dos outros (roubar, reanimar e conjurar do cemitério ou exílio alheio), com a mão e o grimório fechados.
- `test/sync.test.ts`: GET/PUT do estado, controle de versão (409), avisos às mesas (WebSocket e SSE antigo), leitura das cartas só quando preciso, polling, segredo, CORS, limpeza.
- `test-dev/hibernacao.test.ts`: num `wrangler dev`, a partida dorme com a mesa conectada, acorda na jogada e avisa a mesma conexão.
- `test-dev/conexao.test.ts`: a conexão da mesa (reconexão com espera crescente, aba escondida, consulta reserva).
- `test-dev/e2e.test.ts`: sobe o `wrangler dev`, joga pelo cliente MCP e pela API da mesa, e reinicia o servidor para provar que a partida sobrevive.

Para testar a mesa com o servidor no seu computador: rode `npm run dev` (fica em `http://127.0.0.1:8787`), abra a mesa e use esse endereço em **Servidor da partida** (a mesa só aceita `http` para `localhost` e `127.0.0.1`).

As versões de `vitest` e do pacote de testes da Cloudflare estão fixadas de propósito (vitest 3.2 e `@cloudflare/vitest-pool-workers` 0.12), porque o npm 10 falha ao resolver as dependências das versões mais novas.

## API da mesa (resumo)

| Pedido | O que faz |
|---|---|
| `GET /api/<segredo>/estado` | Estado da partida. `?cache=1` inclui as cartas do Scryfall; `?desde=N` responde `{"igual":true}` se nada mudou. `404` com `"vazia": true` se ainda não foi criada. |
| `PUT /api/<segredo>/estado` | Grava `{ "base": N, "estado": {...}, "cartas": {...} }`. `base` é a revisão que a mesa conhece (0 para partida nova). Se não for a atual, responde `409` com o estado mais novo e não grava. |
| `GET /api/<segredo>/ws` | WebSocket: uma mensagem `{ "revisao", "autor" }` ao conectar e a cada nova revisão. Responde `pong` a `ping`. |
| `GET /api/<segredo>/eventos` | Caminho antigo (SSE), só para páginas ainda não atualizadas. Impede a partida de dormir enquanto estiver conectado. |
| `DELETE /api/<segredo>` | Apaga a partida. |
| `POST /mcp/<segredo>` | Conector MCP (Streamable HTTP, sem sessão, respostas em JSON). |
| `POST /mcp/<segredo>/j1` … `/j4` | O mesmo conector, preso a uma vaga: com mais de uma IA pelo conector, cada IA usa o endereço do seu jogador (marcado "IA pelo conector" na mesa). |

O estado tem o mesmo formato JSON que a mesa guarda no `localStorage`. Os campos novos (`etapa`, `pilha`, `mensagens`) são opcionais.

## Arquivos

- `wrangler.toml`: configuração do Worker e do Durable Object (pronta para `wrangler deploy`).
- `src/index.ts`: porta de entrada; confere o segredo e roteia.
- `src/partida.ts`: Durable Object (estado, revisão, eventos, MCP).
- `src/ferramentas.ts`: as ferramentas MCP.
- `src/logica.ts`: as jogadas e o que o Claude enxerga.

## Problemas comuns

- **A mesa mostra `Online ✗`**: o servidor não respondeu. Confira a internet e o endereço. A partida continua salva no aparelho e a mesa tenta de novo sozinha.
- **O Claude diz que a partida não foi criada**: toque em **Criar partida online** na mesa e use o endereço novo no conector.
- **O Claude diz que nenhum jogador é o Claude**: na preparação, escolha **Claude (IA…)** em **Quem controla**.
- **O Claude diz que a partida ainda não começou**: toque em **Começar partida** na mesa.
- **`wrangler deploy` pede login**: rode `npx wrangler login` de novo.
