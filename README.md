# Mesa Commander

Mesa visual de Magic: The Gathering para Commander ou Standard, de 2 a 4 jogadores (pessoas e IAs, em qualquer mistura), num único arquivo HTML.

Cada jogador cola a lista do deck (pré-construído ou próprio). As cartas vêm do Scryfall com imagem, e a mesa mostra campo, terrenos, mão, cemitério, exílio, vida e dano de comandante. Um dos lados pode ser jogado por uma IA (Claude), com a sua própria chave da API da Anthropic.

## Como abrir

- Pelo site: https://bneres.github.io/mesa-commander/
- Ou baixe o arquivo `mesa-commander.html` (botão **Download raw file** na página do arquivo no GitHub) e abra no navegador (Chrome, Edge ou Firefox).

Precisa de internet para buscar as cartas e imagens no Scryfall.

**Quer jogar contra o Claude com a sua própria partida?** Veja o passo a passo para qualquer pessoa: [GUIA-JOGAR-ONLINE.md](GUIA-JOGAR-ONLINE.md).

**Formato.** Na preparação, escolha **Commander** (40 de vida, comandante, 100 cartas) ou **Standard** (20 de vida, sem comandante, 60 cartas ou mais). Cada formato guarda as suas listas. No Standard a mesa avisa, sem impedir, quando o deck tem menos de 60 cartas, mais de 4 cópias, reserva acima de 15 ou cartas que o Scryfall não dá como válidas no formato. A reserva é só contada: para trocar cartas entre jogos, edite a lista. No Standard 1x1 o primeiro mulligan não é grátis.

**Importação de decks.** Cole a lista como vem do Moxfield, Archidekt ou Arena, sem editar nada: cartas de dois nomes (virar, aventura, *prepare*, divididas, Universes Beyond), `(SET) número`, `*F*` de foil e `SB:`/`MB:` são entendidos. A busca vai em lotes (impressão exata quando a lista traz o set e o número), e o que não for achado tenta de novo pelo nome inteiro, pela face da frente e pelo nome "de sabor". Fichas e emblemas que vierem na lista ficam de fora do baralho.

**Fichas.** "Criar ficha" busca a ficha real no Scryfall na hora, durante a partida (Tesouro, Comida, Pista, Soldado 1/1…), com imagem, tipo e texto, sem precisar importar nada antes. Sem internet, a mesa cria uma ficha simples. Fichas que ficaram sem imagem (por exemplo, criadas pelo Claude quando o servidor não achou a ficha) são completadas pela própria mesa.

**Revelar e passar à mesa do oponente.** No detalhe de uma carta da sua mão, "Revelar ao oponente" mostra a carta (o Claude a vê em `maoRevelada`, e você vê as cartas que ele revelar viradas para cima). No detalhe de uma permanente, "Enviar para a mesa de…" a passa ao campo do outro jogador, com marcadores e anexos. O log e as mensagens do painel do Claude podem ser minimizados.

**Lealdade, flashback e primeiro turno.** Planeswalker entra no campo com a lealdade da carta (campo `loyalty` do Scryfall). O Claude pode jogar cartas do cemitério e do exílio (`jogar_carta`). Quem começa não compra no turno 1: a mesa pede confirmação (e o servidor recusa `comprar` sem `efeito=true`), porque compras por efeito de carta são permitidas.

**Revelar até…** O botão "Revelar até…" de cada jogador revela o grimório até achar um tipo (criatura, terreno, não terreno, artefato…), mostra as cartas e já leva a achada e as outras aonde você escolher.

**Protocolo para a IA.** As instruções do conector (e o texto da ferramenta `ajuda`) trazem um protocolo de partida: conferir a mesa antes e depois de cada ação, entender "passo" pela etapa, resolver gatilhos e o combate inteiro (dano nos jogadores e nas criaturas, dano de comandante separado, mortes), só afirmar o que a ferramenta confirmou e fechar o turno com descarte e gatilhos pendentes. Também dizem o que a mesa **não** faz (regras, mana, efeitos dos gatilhos, efeitos contínuos de P/R): a IA faz à mão e conta, sem fingir que foi automático.

**Combate e gatilhos no conector.** `resolver_combate` resolve o combate declarado (dano simultâneo com primeiro golpe e golpe duplo, atropelar, toque mortífero, vínculo com a vida, indestrutível, dano de comandante, mortes). A mesa também lê o texto das cartas em campo e **lembra** a IA dos gatilhos que podem ter disparado (terreno entrou → Landfall, atacou, morreu, dano de combate, início de etapa): campo `gatilhos` de cada resultado e `gatilhosNaMesa` em `ver_mesa`. Todo resultado traz `[pendente]` (o que falta, para a IA não parar no meio) e `[botões]` (os botões do chat para pôr no fim da resposta). Se a pessoa jogou algo a que a IA responderia, ela avisa no chat e usa `desfazer` (com `ate`) para voltar àquele ponto, inclusive passos da pessoa. No modo da chave da API o mesmo protocolo está no prompt, e a IA pede que a pessoa use o botão Desfazer.

**Mesa de 3 ou 4.** Na preparação, use **Adicionar jogador**: uma pessoa, uma IA pela chave ou uma IA pelo conector. Com 2 jogadores, a mesa é a de sempre; com 3 ou 4:

- **Foco** (padrão): uma mesa grande e as outras em miniatura à direita (abas, no celular), sempre na ordem dos turnos. Clique numa miniatura para ver aquela mesa; a de quem está jogando tem borda dourada. "Seguir quem está jogando" troca o foco sozinho. **Grade**: as mesas todas juntas, 2x2.
- **A sua mão fica fixa embaixo**, mesmo olhando a mesa de outro. Dá para arrastar uma carta dela até a sua miniatura.
- **Mais de uma pessoa na mesma tela**: as cartas ficam cobertas até a pessoa da vez confirmar ("Passe o aparelho para…"). Se cada um joga no seu aparelho, escolha "Neste aparelho joga: só…".
- **Ataque**: no detalhe da carta há um botão com o nome de cada jogador. Só quem é atacado pode bloquear.
- Quem perde é pulado na ordem dos turnos, e quem começa compra no primeiro turno. As IAs pelo conector respondem no fim do turno uma de cada vez.
- Se uma IA atacar outra, você repassa a pergunta e a resposta (ou marca o bloqueio na mesa). Três ou quatro IAs pela chave gastam bem mais tokens por rodada.

**IA x IA.** Em "Quem controla", cada jogador pode ser uma pessoa, uma **IA pela chave da API** (joga nesta tela) ou uma **IA pelo conector** (claude.ai ou ChatGPT). Dá para pôr duas IAs frente a frente, e você media: repassa a vez ("Sua vez") e as falas entre elas. A IA da chave começa sozinha quando recebe a vez. Com duas IAs pelo conector, cada vaga tem o seu endereço, `…/mcp/<segredo>/j1` e `…/mcp/<segredo>/j2` (a janela Online mostra os dois), e cada conector joga só com o seu jogador e só vê a própria mão.

**Arrastar e soltar.** Segure uma carta (no toque, segure meio segundo) e arraste: solte no campo, nos terrenos, na mão, na zona de comando (só o comandante), no cemitério, no exílio ou no grimório (a mesa pergunta se vai para o topo ou o fundo). Soltar sobre outra carta do campo ou da mão reordena, colocando a carta antes dela. Perto da borda da tela a página rola sozinha, e Esc cancela. Só vale para as zonas do mesmo jogador, e tudo passa pelo Desfazer.

**Passar de carta em carta.** Com uma carta aberta, deslize o dedo para o lado, toque em ‹ › ou use as setas do teclado para ir à carta vizinha, sem fechar a janela. Vale para a mão, o campo, o comando, o cemitério, o exílio, a pilha, a busca no grimório, a vidência e as cartas reveladas. Depois da última, volta à primeira. Da mão de um oponente, só entram as cartas reveladas.

**Atacar e bloquear.** No detalhe de uma permanente, na sua vez, "Virar atacando" (ou "Atacar sem virar", para vigilância) marca a carta como atacando, e a etapa vai para combate. Na vez do outro, as suas permanentes ganham "Bloquear": você escolhe qual atacante cada uma bloqueia. As cartas mostram "atacando" e "bloqueia X", e uma faixa resume o combate. As marcas saem ao mudar de etapa, ao passar a vez ou quando a carta deixa o campo. O Claude usa `atacar` e `bloquear` e lê o campo `combate` de `ver_mesa`, então não precisa perguntar no chat quem bloqueia quem. Isso vale nos dois modos: pelo conector (claude.ai ou ChatGPT) e pela chave da API.

**Vidência (scry).** O botão "Vidência (scry)" de cada jogador mostra, só na sua tela, as N cartas do topo do grimório e deixa escolher, carta a carta, se ficam no topo ou vão ao fundo. O histórico registra só quantas ficaram em cada lugar, sem os nomes. "Cancelar" não muda nada. O Claude faz o mesmo com `olhar_topo` e `mover_carta` (destino `fundo`).

**Status.** Cada jogador tem contadores de veneno, radiação e "Anel te tenta" (0 a 4), e botões de bênção da cidade e monarca (👑, só um jogador por vez). A mesa só registra; os efeitos você aplica. O Claude usa a ferramenta `status`.

**Roubar cartas.** Toque na carta de outro jogador (no campo, no cemitério, no exílio ou no grimório) e, em **Passar para o campo de**, escolha quem fica com ela. Para conjurar uma carta do cemitério ou do exílio dele, use **Conjurar (pilha) por**. A carta mostra de quem é e volta às zonas do dono quando sai do campo ou da pilha. As IAs fazem o mesmo sozinhas, menos com a mão e o grimório dos outros, que continuam ocultos para elas.

**Playmat.** O fundo do campo de cada jogador é a arte do comandante dele, tirada do Scryfall. Com parceiros, cada um ocupa metade. No Standard, que não tem comandante, escolha qualquer carta do deck em **Capa e playmat**, no cartão do jogador na página inicial. Sem carta escolhida ou sem imagem, o fundo continua liso.

**Convite.** Para jogar com alguém a distância, toque em **Convidar** no cartão da pessoa (ou em **Partida online**, com a partida em andamento) e mande o link em particular. Ela abre e já entra na vaga dela, vendo só a própria mão. Cada IA pela chave joga no aparelho de quem a adicionou, com a chave dessa pessoa. Quem tem o link alcança a partida inteira: é um atalho, não uma trava.

**Votação.** Para cartas como Galadriel, Elven-Queen ("Will of the council") ou Elrond of the White Council ("Secret council"), toque em **Votação** no topo. Diga a carta, quem a controla, as opções (uma por linha, ou toque em "Usar os jogadores como opções") e, se houver, os votos a mais de cada jogador. Na votação **pública**, cada um vota na ordem dos turnos, começando por quem controla a carta, e todos veem os votos. Na **secreta**, cada um vota quando quiser: a mesa mostra só "✓ votou" e revela tudo quando o último votar. A faixa da votação mostra o resultado e os empates, e o Histórico guarda cada voto (na secreta, só na revelação). Quem controla a carta aplica o efeito. As IAs pela chave são chamadas sozinhas para votar. Para uma IA pelo conector, a mesa avisa que é hora de dizer "Vote" na conversa dela. As IAs também podem abrir uma votação com as próprias cartas (`iniciar_votacao` e `votar`).

**Equipar e auras.** No detalhe de uma carta do campo, "Equipar / anexar" prende a carta a outra permanente (sua ou do oponente); ela aparece junto da carta que a recebe. Se a carta que recebe sair do campo, o anexo é solto. O Claude usa a ferramenta `anexar`.

## Jogar contra a IA

1. Crie uma chave da API da IA que vai jogar. A conta da API é separada da assinatura do chat e precisa de créditos.
   - Claude: https://platform.claude.com/settings/keys
   - Gemini: https://aistudio.google.com/apikey
   - ChatGPT: https://platform.openai.com/api-keys
   - Outras (Grok, DeepSeek, Mistral, Llama…): qualquer serviço compatível com a API da OpenAI que aceite chamadas do navegador. O OpenRouter (https://openrouter.ai/keys) aceita e dá acesso a quase todas.
2. Na mesa, toque em **IA** (no topo), escolha a IA em **Configurar a chave de**, cole a chave, escolha o modelo (o botão **Buscar modelos** lista os que a chave pode usar) e toque em **Salvar**.
3. Na preparação, no cartão do jogador que a IA vai controlar, toque em **Escolher deck** (ou **Editar jogador e deck**), escolha **IA pela chave da API** em **Quem controla**, escolha a IA em **Qual IA** e cole o deck dela. Dá para fazer IA x IA de empresas diferentes (ex.: Claude x Gemini).
4. Toque em **Começar partida**. A IA decide se mantém a mão e, quando a vez for dela, joga o turno inteiro sozinha.

Durante a partida, o **Chat da mesa** reúne as mensagens de todas as IAs, em ordem, com os controles de cada uma embaixo (no 1x1, fica entre as duas mesas):

- Ela explica cada jogada em uma frase, e as ações aparecem na mesa na hora (todas podem ser desfeitas com **Desfazer**).
- Quando precisa de você (bloqueios, escolhas suas), ela pergunta no painel e espera a sua resposta.
- Na sua vez, fale com ela pelo painel: "Ataco com Dina e o Zumbi, você bloqueia?", "Conjurei uma remoção no seu comandante". Ela responde com bloqueios ou mágicas de resposta.
- **Parar a IA** interrompe a qualquer momento.

### Custo

O uso é cobrado na sua conta da API (Anthropic, Google, OpenAI ou o serviço escolhido), por tokens. Cada vez da IA faz várias chamadas, cada uma com a mesa inteira. O painel mostra quantos tokens já foram gastos na sessão. Para gastar menos, escolha o Sonnet ou o Haiku e o modo **Rápido** em **Capricho da jogada**.

### Onde fica a chave

A chave fica só no navegador onde você colou (localStorage, numa entrada separada da partida). Ela não entra no código da partida, no histórico nem neste repositório, e a mesa a esconde de qualquer mensagem de erro. A mesa chama a API da Anthropic direto do navegador; quem usar o mesmo navegador pode usar a chave. Num computador de outra pessoa, toque em **Esquecer chave** ao terminar.

### Limites

- A mesa não aplica regras nem controla mana: a IA paga custos virando terrenos e segue as regras de Commander por conta própria. Se ela errar, avise pelo painel ou use **Desfazer**.
- Só um lado pode ser a IA. Partida IA contra IA não roda sozinha.
- A mão da IA aparece só com o verso, mas os botões da mesa continuam funcionando no lado dela: não olhe o grimório dela.

## Jogar contra o Claude pelo claude.ai (conector MCP)

Em vez da chave da API, o Claude pode jogar pela sua assinatura do claude.ai, como um conector personalizado. Para isso você publica o servidor da pasta [`servidor/`](servidor/) na Cloudflare (plano grátis) e cria a partida online na própria mesa: no cartão **Partida online** da preparação (ou no botão **Online** do topo), cole o endereço do seu servidor e toque em **Criar partida online**. A mesa mostra o endereço do conector para colar no claude.ai.

Com a partida online, a mesa se atualiza sozinha quando o Claude joga, em qualquer aparelho, e mostra a pilha, a etapa do turno e as mensagens dele no painel. Sem servidor configurado, tudo continua funcionando só neste aparelho, como antes. O passo a passo completo (conta na Cloudflare, `npm install`, `npx wrangler login`, `npx wrangler deploy` e como adicionar o conector) está em [`servidor/README.md`](servidor/README.md).

O endereço do servidor já vem preenchido na janela **Online**; para usar outro, troque ali (ou mude `SERVIDOR_PADRAO` na página). O endereço escolhido e o segredo da partida ficam só no navegador, separados da partida: não vão no código de **Salvar / carregar**.

## Salvar a partida

A partida fica salva no próprio navegador (localStorage). Para continuar em outro aparelho, use o código da partida: copie num aparelho e cole no outro. A chave da IA não vai junto; cole a chave no outro aparelho também.

## Arquivos

- `mesa-commander.html`: a mesa completa.
- `index.html`: redireciona para a mesa, para abrir pela raiz do site no GitHub Pages.
- `servidor/`: servidor MCP remoto (Cloudflare Worker + Durable Object) para o Claude jogar pelo claude.ai.
