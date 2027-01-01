# Plano de implementação — Escritórios pareados

- **Spec:** [escritorios-pareados.md](escritorios-pareados.md)
- **Status:** fases 0, 1 e 2 prontas, e os bonecos (EP-12) da fase 3. A fase 1 foi provada entre um Mac e um PC com Windows em 2026-12-31. A fase 2 foi provada entre dois escritórios no mesmo Mac, com agentes de verdade. Falta o que está em "Ainda sem prova".

## Como ler

Cada fase termina com algo que roda e pode ir para uma beta. Regras de todo ticket:

- `npm run typecheck`, `npm run lint`, `npm test` e `npm run contrast` verdes.
- Lógica nova em funções puras de `src/shared`, com teste.
- Tudo que chega da rede passa por esquema zod antes de qualquer uso.
- Log sem conteúdo de mensagem, código de pareamento ou chave.
- Sem computador pareado, nada muda: nenhuma porta abre e nenhum timer roda.

## Visão geral

| Fase | Entrega | Tickets | Depende de |
|---|---|---|---|
| 0 · Provar | O caminho do Tailscale funciona nas duas máquinas | S-1, S-2 | — |
| 1 · Ver | Parear, ver os andares e os agentes do PC no Mac | EP-01 a EP-06 | 0 |
| 2 · Comandar | Conversar, contratar, responder, receber | EP-07 a EP-11 | 1 |
| 3 · Conviver | Bonecos, tickets entre computadores, git, PR | EP-12 a EP-15 | 2 |
| 4 · Depois | Agente delega entre computadores, escolha automática, celular | a detalhar | 3 |

A fase 1 já é útil e só lê. A revisão de segurança acontece no fim da fase 1, antes de existir qualquer comando remoto.

```
S-1 ─► EP-01 ─► EP-02 ─► EP-03 ─► EP-04 ─┬─► EP-06 ─► EP-07 ─► EP-08 ─► EP-09 ─► EP-10 ─► EP-11
S-2 ─────────────────────► EP-05 ────────┘                                         │
                                                          EP-12 · EP-13 · EP-14 ─► EP-15
```

## Fase 0 — Provar

### S-1 · O caminho do Tailscale

Um script em `spikes/pareados/`, fora do app: eco por WebSocket em `127.0.0.1`, publicado com `tailscale serve --bg --tcp`.

Responder, no Mac e no Windows:

1. O WebSocket passa e aguenta 30 minutos parado, com `ping`?
2. O `serve --tcp` pede administrador, ou certificado HTTPS ligado na rede?
3. O `--proxy-protocol` entrega o IP de origem certo, e o `tailscale whois` diz o dono?
4. Volta sozinho depois de reiniciar o computador e o Tailscale?
5. Onde está o CLI em cada instalação (App Store, avulsa, Windows)?
6. O que aparece quando a chave venceu ou outra pessoa entrou no Windows?

**Aceite:** respostas no ADR 0024. Se 1 ou 2 falhar, testar o caminho B da spec. No fim, desligar o que o script publicou, sem tocar em outras portas já publicadas.

### S-2 · Volume de eventos

Contar eventos e bytes por segundo com 8 agentes trabalhando, no modo demo e num escritório real.

**Aceite:** número de pico na spec e a decisão de agrupar ou não os eventos.

## Fase 1 — Ver

**Pronta.** O que mudou em relação ao texto dos tickets:

- Sem `ws`: a linha é TCP com quadros próprios, cifrada ([ADR 0025](../adr/0025-a-linha-entre-dois-escritorios.md)). `keys.ts` e `pairing.ts` viraram `store.ts`, `wire.ts` e uma parte de `host.ts` e `client.ts`. Não há `router.ts`: ele nasce na fase 2, com os comandos.
- `state.floors` serve ao mapa, ao elevador e à lista de agentes. As outras telas seguem com `settings.projects`, só com andares daqui, porque nada nelas vale à distância ainda.
- Os andares de lá são montados quando chegam, não na primeira visita. Os daqui não são refeitos por causa deles.
- Medido com 9 agentes remotos e 3 andares: 60 quadros por segundo com e sem o par.
- A revisão de segurança (um agente que não escreveu o código) não achou nada crítico nem alto. Achou 4 falhas médias e 8 baixas. O mesmo agente conferiu as correções e achou mais 6 (2 médias, 4 baixas). Todas foram corrigidas, com testes.

### EP-01 · Contrato e ids

- **Arquivos:** `src/shared/types/remote.ts`, `src/shared/remote.ts`.
- **Conteúdo:** mensagens, níveis, versão do protocolo, `toPeerId` e `fromPeerId`, funções que põem e tiram o prefixo de cada evento, lista de métodos por nível.
- **Aceite:** ida e volta de cada evento não perde campo. Um teste trava a lista de métodos: crescer exige mudar o teste.

### EP-02 · Chaves e pareamento

- **Arquivos:** `src/main/remote/keys.ts`, `src/main/remote/pairing.ts`.
- **Conteúdo:** par Ed25519 no cofre, código de 12 caracteres, confirmação no anfitrião, arquivo `remoto.json` com modo 600 e fora dos backups.
- **Aceite:** código vencido, repetido ou errado 5 vezes é recusado. Sem cofre, explica e não pareia. A chave não aparece em log, erro, backup ou exportação.

### EP-03 · Porteiro (anfitrião)

- **Arquivos:** `src/main/remote/host.ts`, `src/main/remote/tailscale.ts`, `src/main/index.ts`.
- **Conteúdo:** servidor `ws` em `127.0.0.1`, prova de identidade, `snapshot`, eventos filtrados por andar e nível, limites, registro, "Pausar acesso remoto".
- **Aceite:** testes de ataque: sem prova, prova repetida, `Origin`, corpo grande, método fora da lista, andar escondido. Todos recusados. Desfazer o pareamento derruba a conexão aberta.

### EP-04 · Cliente (mestre)

- **Arquivos:** `src/main/remote/client.ts`, `src/main/remote/router.ts`.
- **Conteúdo:** conectar, reconectar de 1 a 60 s, validar o que chega, pôr o prefixo e mandar para a tela, avisos do sistema para pedidos e resultados remotos.
- **Aceite:** derrubar a rede no meio e voltar deixa a tela igual à do anfitrião. Eventos remotos não disparam bots, rotinas nem o livro de custos do mestre.

### EP-05 · Andares locais e remotos na tela

- **Arquivos:** `src/renderer/src/state.ts`, `game/floors.ts` e os 23 arquivos que usam `settings.projects`.
- **Conteúdo:** `state.floors`. Primeiro só com os locais, sem mudar nada. Depois com os remotos, montados só na primeira visita.
- **Aceite:** o primeiro passo não muda nenhuma captura de tela. Com andares remotos, o FPS cai até 5%.

### EP-06 · Tela de computadores e elevador

- **Arquivos:** `src/renderer/src/ui/computers/`, `ui/hud/`, `world/upper-floor.ts`.
- **Conteúdo:** Configurações → Computadores, pareamento, grupo no elevador, faixa de cor, estados "conectando", "dormindo" e "atualize o app".
- **Aceite:** parear do zero só pela tela, sem copiar comando nenhum.

**Fim da fase 1:** revisão de segurança por um agente que não escreveu o código. Achado alto bloqueia a fase 2.

## Fase 2 — Comandar

> Pronta em 2026-12-31. O que mudou no caminho está no [ADR 0026](../adr/0026-ordens-entre-dois-escritorios.md). "Descartar" ficou só no computador do agente.

### EP-07 · Comandos com prefixo

- **Conteúdo:** o roteador envia `call`. O anfitrião confere nível e andar, recusa repetição e chama o `AgentManager`.
- **Aceite:** reenviar o mesmo comando não executa duas vezes.

### EP-08 · Conversar

- **Conteúdo:** `send`, `interrupt`, `compact`, `clearContext`, log sob demanda.
- **Aceite:** `!comando` e anexo com caminho são recusados no anfitrião, mesmo com um cliente alterado.

### EP-09 · Contratar e dispensar

- **Conteúdo:** campo "Onde", contratar por id de andar, contas e uso do anfitrião, dispensar sem diálogo nativo.
- **Aceite:** pasta livre e "Sem pedir nada" são recusados. O teto de gasto do anfitrião vale.

### EP-10 · Permissões

- **Conteúdo:** cartão com o nome do computador, sem "Sempre permitir". `respond` passa a dizer quem já respondeu.
- **Aceite:** responder nos dois ao mesmo tempo dá uma decisão só, e os dois veem de quem foi.

### EP-11 · Resultados

- **Conteúdo:** relatório, diff e commit à distância. "Descartar" só com confirmação na tela do mestre.
- **Aceite:** resultado que saiu com o mestre fechado aparece quando ele volta.

## Fase 3 — Conviver

- **EP-12 · Bonecos (pronto):** presença nos dois sentidos, movimento suave, some quando a conexão cai.
- **EP-13 · Tickets:** delegar um ticket do Mac a um agente do PC. O relatório volta ao ticket, também depois de uma queda.
- **EP-14 · Mesmo projeto:** reconhecer pelo `origin`, avisar de commits não enviados ou atrasados.
- **EP-15 · PR à distância:** `git push` e `gh pr create` no anfitrião, com confirmação no mestre. Atualizar o README e o guia.

## Provado entre um Mac e um PC (2026-12-31)

- Parear pela tela, nos dois sentidos, em cerca de 15 segundos. Pareando de novo, o segundo lado pode levar mais 10.
- Uma mudança no PC aparece no Mac em 0,11 a 0,18 s, com 0,08 s de espera proposital.
- O PC mantém 60 quadros por segundo com os andares do Mac na tela.
- App morto à força: a porta fica no Tailscale. Ao reabrir, o app a reconhece, publica a nova, e o Mac volta sozinho em 5 s.
- Saída normal: as portas dos dois lados são desligadas.
- Um terceiro aparelho da mesma rede não recebe um byte: lixo cai na hora, silêncio cai em 5 s.

O teste real achou dois defeitos que o teste em um computador só não mostrava, já corrigidos:

- O Windows ignora a chamada a uma porta fechada, em vez de recusar. O app dizia "Fora do ar" com o PC ligado. Agora pergunta ao Tailscale.
- Desfazer o pareamento fecha a porta logo em seguida, e o outro lado ficava com os andares por 20 s, dizendo "App fechado". Agora a despedida diz que acabou.

**Ainda sem prova:** ordens entre o Mac e o PC pela rede de verdade, queda do Wi-Fi, PC dormindo, reinício do PC, chave do Tailscale vencida, tailnet sem HTTPS, troca de usuário no Windows.

## Teste nas duas máquinas

Roteiro antes de cada beta, com um Mac e um PC de verdade:

1. Parear do zero pela tela.
2. Contratar no PC, tirar o Wi-Fi do Mac por 1 minuto, voltar.
3. Deixar o PC dormir com um agente trabalhando.
4. Trocar de usuário no Windows.
5. Abrir versões diferentes do app em cada lado.
6. Desfazer o pareamento no meio de uma tarefa.
7. Tentar conectar de um terceiro aparelho da rede.
