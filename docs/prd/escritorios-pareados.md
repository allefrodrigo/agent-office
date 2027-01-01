# Spec — Escritórios pareados (um Agent Office comanda o outro)

- **Status:** aprovada em 2026-12-30. Fase 1 (parear e ver) implementada, em teste. As fases 2 e 3 não começaram.
- **Base do estudo:** código da 0.5.1 e documentação do Tailscale lida em 2026-12-30.
- **Plano de implementação:** [escritorios-pareados-plano.md](escritorios-pareados-plano.md)
- **Prova do caminho:** [ADR 0024](../adr/0024-caminho-entre-escritorios-pareados.md)
- **Como a linha funciona:** [ADR 0025](../adr/0025-a-linha-entre-dois-escritorios.md)
- **Guia de uso:** [Dois computadores, um escritório](../guias/dois-computadores.md)

## Resumo

Dois computadores seus, cada um com o Agent Office aberto, se conectam pelo Tailscale. No elevador do Mac aparecem os andares do PC. Você sobe até lá, vê os agentes do PC trabalhando, conversa com eles, responde aos pedidos de permissão e contrata agentes que rodam **no PC, nas pastas do PC**. Quem está no PC vê o seu boneco andando pelo escritório dele.

A relação tem dois papéis:

- **Mestre:** quem vê e manda.
- **Anfitrião:** quem roda os agentes e decide o que o mestre pode fazer.

Cada computador escolhe os seus papéis. O Mac pode ser mestre do PC sem que o PC mande no Mac, ou os dois podem mandar um no outro.

**Recomendação:** dá para fazer, e a estrutura atual ajuda. A tela já fala com o processo principal por um contrato único, com estado, eventos e comandos. Falta levar uma parte pequena desse contrato para outro computador, com segurança.

## Como fica para você

1. **Parear.** No PC: Configurações → Computadores → "Aceitar um computador". Aparece um código. No Mac: "Conectar a um computador", você escolhe o PC na lista do Tailscale e digita o código. O PC mostra quem quer entrar e o que vai poder fazer. Você confirma.
2. **Ver.** O elevador do Mac ganha o grupo "PC" com os andares de lá. Um ponto verde diz que está conectado.
3. **Delegar.** No andar "FoodWise · PC", tecla `N`, você descreve a tarefa. O agente nasce no PC, na pasta do PC, com a conta do Claude do PC.
4. **Responder.** O agente do PC pede permissão. O cartão aparece nos dois computadores. Quem responder primeiro decide, e o outro cartão some.
5. **Receber.** O resultado chega ao Mac com o relatório e os arquivos mudados.

## Como funciona

```
MAC (mestre)
  tela ─► roteador ─┬─ id local ───────► AgentManager do Mac
                    └─ id "peer:pc:…" ─► cliente remoto
                                             │
                              Tailscale (WireGuard, cifrado)
                                             │
PC (anfitrião)                               ▼
  tela ◄── AgentManager do PC ◄── porteiro em 127.0.0.1
                                  (chave, nível, validação)
```

O agente nunca sai do anfitrião. Pela rede passam só o estado, o texto e os comandos. Se a conexão cair, o agente continua trabalhando.

## Estudo

### O que o código já oferece

| Achado | Onde | Consequência |
|---|---|---|
| A tela só usa `window.office`: 202 métodos, 331 chamadas em 89 arquivos | `src/shared/types/ipc.ts`, `src/preload/index.ts` | O desvio para a rede fica no processo principal. As chamadas da tela quase não mudam |
| O estado inicial e os eventos já são JSON | `OfficeState`, `OfficeEvent` | O mestre aplica os eventos do anfitrião com o mesmo `State.apply` |
| Todo comando se dirige a um id | `ipc/agents.ts` | Um prefixo no id basta para saber em qual computador executar |
| O andar é encontrado pela pasta ou pelo id do projeto | `src/shared/projects.ts` | Um andar remoto cabe no mesmo modelo |
| A ponte do terminal já tem token, limite de corpo e recusa `Origin` | `src/main/bridge.ts` | O porteiro segue o mesmo molde |
| O cofre do sistema já guarda segredos | `src/main/crm/vault.ts` | A chave do pareamento usa o mesmo caminho |
| A cafeteira já mantém o computador acordado | `src/main/caffeine.ts` | Resolve o PC que dorme no meio da tarefa |

### O que atrapalha

| Achado | Onde | O que fazer |
|---|---|---|
| Há 176 canais entre a tela e o principal, incluindo CRM, contas e backups | `src/main/ipc/` | Nunca expor todos. Criar uma lista curta e própria para a rede |
| Mensagem que começa com `!` roda direto no shell | `ipc/agents.ts`, `shell-mode.ts` | Recusar quando vem da rede |
| Um anexo pode ser um caminho, e o app lê o arquivo do disco | `attachments.ts` | Da rede, aceitar só o conteúdo, nunca o caminho |
| Contratar aceita qualquer pasta que exista | `cleanHire` | Da rede, aceitar só o id de um andar |
| Descartar, abrir PR e dispensar com cópia abrem diálogo nativo | `ipc/worktrees.ts` | O diálogo travaria no PC, sem ninguém para clicar. Confirmar na tela do mestre |
| Responder a um pedido já resolvido não devolve nada | `decisions.ts`, `respond` | Devolver "já respondido no PC" |
| Avisos do sistema saem dos eventos do `AgentManager`, não do `broadcast` | `src/main/index.ts` | O mestre precisa avisar por conta própria |
| `settings.projects` aparece em 44 lugares de 23 arquivos da tela | `src/renderer/src` | Criar `state.floors`, com andares locais e remotos |
| Resultado e pedido usam `uuidSchema` | `validate.ts` | O roteador tira o prefixo antes de validar |

### Peso na rede

Medido num escritório real, com 6 agentes: o resumo de um agente tem 684 bytes (mediana) e uma linha de log tem 608 bytes. Entre o Mac e o PC na mesma rede, o `tailscale ping` respondeu em 4 a 6 ms. É pouco dado, e a demora não se nota.

Com 8 agentes no modo demo, os eventos somam 3,3 KB por segundo em média e 11,2 KB no pico. Pelo caminho escolhido passaram 10 MB por segundo. **Não é preciso agrupar eventos.**

Os logs somam 640 KB nesse escritório. Por isso eles só viajam quando você abre o painel de um agente.

### Caminhos avaliados

| Caminho | A favor | Contra | Veredito |
|---|---|---|---|
| **A. `tailscale serve --tcp` na frente de uma porta em `127.0.0.1`** | O app continua sem porta aberta na rede. Não depende do firewall do Windows. Sem certificado | Depende do CLI do Tailscale | **Escolhido** |
| B. Escutar direto no IP do Tailscale | Não usa o `serve` | Pede regra no firewall do Windows. O IP some quando o Tailscale cai | Reserva. O spike S-1 mostrou que não é necessário |
| C. `serve --https` | O Tailscale identifica a pessoa em cabeçalhos | O nome da máquina vai para um registro público de certificados. A documentação não garante WebSocket | Descartado |
| D. SSH | Já existe, bom para manutenção | Sem estado ao vivo nem cartões. Dá acesso total ao computador | Descartado |
| E. Tela remota (RDP, VNC) | Pronto hoje | É ver outra tela, não delegar. Ocupa a sessão do PC | Descartado |
| F. Sincronizar os arquivos de dados | Simples | Dois apps gravando o mesmo `office.json` corrompem os dados | Descartado |
| G. Servidor na nuvem | Funciona sem Tailscale | Tira os dados da sua rede, custa e vira um alvo | Descartado |

### Uma tela só ou duas?

| Modelo | Como é | Custo |
|---|---|---|
| Visitar | A janela inteira troca para o escritório do PC | Cada uma das 202 funções precisaria saber se vale à distância |
| **Andares remotos** | Os andares do PC entram no elevador do Mac | Muda o elevador, a lista de andares e poucas telas |

**Andares remotos** ganha: você vê os dois computadores juntos, recebe os cartões no mesmo lugar e delega para qualquer um sem trocar de janela.

## Decisões

1. **Estado se sincroniza, animação não.** Cada tela anima os agentes por conta própria, a partir do status. Só o seu boneco manda posição.
2. **Id com prefixo.** Tudo que vem do anfitrião entra no mestre como `peer:<computador>:<id>`. O roteador vê o prefixo e manda pela rede.
3. **O anfitrião é a autoridade.** Ele valida tudo de novo e aplica o próprio teto de gasto, limite de conta e modo de permissão. O mestre pede, não ordena.
4. **O mestre não grava dados do anfitrião.** Guarda só o pareamento. Sem conexão por 20 s, os andares de lá saem da tela e o elevador diz por quê.
5. **Credenciais não viajam.** Cada computador usa os próprios logins do Claude, do GitHub e do CRM.
6. **Contrato próprio e com versão.** `RemoteAPI` é uma lista separada de `OfficeAPI`. Função nova no app não fica remota por acidente.
7. **TCP com quadros próprios, cifrado de ponta a ponta.** Trocou o WebSocket previsto aqui: menos uma dependência, e o navegador não fala essa língua. Os motivos estão no [ADR 0025](../adr/0025-a-linha-entre-dois-escritorios.md).

## Permissões

O anfitrião escolhe um nível para cada mestre:

| Nível | Pode |
|---|---|
| **Ver** | Andares, agentes, status, resultados e o seu boneco |
| **Conversar** | Ver + mandar mensagem, anexar arquivo, interromper |
| **Comandar** | Conversar + contratar, delegar ticket, responder a permissões, dispensar, commitar |

Em todo nível, **nunca** pela rede:

- `!comando`, `/comando` e terminal;
- `@arquivo` de fora da pasta do agente;
- modo "Sem pedir nada", nem falar com um agente que já está nele;
- pasta fora dos andares do anfitrião;
- "Sempre permitir": à distância existe só "Permitir" e "Negar";
- configurações, contas, backups, CRM, WhatsApp, reuniões e bots.

O anfitrião também marca **quais andares** cada mestre enxerga. Um andar novo nasce escondido.

## Segurança

> **WARNING (execução remota):** um mestre no nível "Comandar" roda código no anfitrião, com o seu usuário. Quem tomar o Mac toma o PC. Por isso o padrão é "Ver", o nível sobe só na tela do anfitrião, e desfazer o pareamento em qualquer lado corta o acesso na hora.

> **WARNING (rede aberta por padrão):** numa rede Tailscale nova, todo aparelho alcança todos os outros, inclusive servidores. Estar na rede não prova nada. O porteiro só responde a computadores pareados.

Medidas obrigatórias:

1. **Escuta só em `127.0.0.1`.** Nunca `0.0.0.0`, nunca Funnel, que publicaria na internet.
2. **Chaves por computador.** Cada app cria um par Ed25519 e guarda a parte privada no cofre do sistema. Sem cofre, não pareia. A chave fica fora de backup, log e exportação.
3. **Código de pareamento.** 12 caracteres, vale 5 minutos, uma vez, 5 tentativas. Ele assina as chaves públicas dos dois lados, e o anfitrião confirma na tela.
4. **Toda conexão se prova.** Cada lado assina um desafio novo. Sem prova em 5 segundos, ou com mais de 4 KB num quadro antes dela, a conexão cai.
5. **Navegador não entra.** A conversa não é HTTP nem WebSocket: o primeiro quadro de uma página já derruba a conexão.
6. **Segunda conferência.** O `serve` informa o IP de origem (`--proxy-protocol`), e o `tailscale whois` diz de quem é. Dono diferente ou aparelho com tag: recusa. Essa conferência só recusa, nunca aceita: um programa do mesmo computador consegue forjar o IP de origem (testado no S-1). Quem prova a identidade é a chave.
7. **Tudo é validado nos dois lados.** O mestre também desconfia do anfitrião: ids, imagens e textos passam por esquema, e o Markdown segue pelo DOMPurify.
8. **Limites.** Na fase 1, 64 KB por mensagem do convidado e 60 a cada 10 s. Na fase 2, 3 contratações por minuto.
9. **Registro.** O anfitrião anota quem fez o quê e quando, sem o conteúdo. No log do agente aparece "Permitido por você, pelo Mac".
10. **Freio.** "Pausar acesso remoto" fica no topo da tela do anfitrião enquanto alguém está conectado.

O nível "Conversar" merece atenção: uma mensagem a um agente em "Aceitar edições" já muda arquivos. A tela do pareamento diz isso.

Recomendado, fora do app: limitar a porta aos seus aparelhos na política do Tailscale. Numa política que ainda libera tudo, esta regra sozinha não restringe nada. É preciso trocar a regra geral, e isso afeta os outros aparelhos.

```json
{ "grants": [{ "src": ["autogroup:member"], "dst": ["autogroup:self"], "ip": ["tcp:PORTA"] }] }
```

## Protocolo

> A fase 1 usa menos mensagens: a apresentação cifrada, `ready`, `patch` (o que mudou no que aquele computador pode ver, no lugar de `snapshot` e `event`), `ping` e `bye`. Veja o [ADR 0025](../adr/0025-a-linha-entre-dois-escritorios.md). A tabela abaixo é o desenho original, e `call`, `watch` e `presence` valem para as fases 2 e 3.

Mensagens JSON, uma por quadro:

| Mensagem | Sentido | Conteúdo |
|---|---|---|
| `hello` / `proof` | os dois | versão do protocolo, id do computador, desafio e assinatura |
| `welcome` | anfitrião → mestre | nível, andares visíveis, funções aceitas |
| `snapshot` | anfitrião → mestre | andares, squads, agentes, pedidos e resultados |
| `event` | anfitrião → mestre | `seq` e um `OfficeEvent` da lista permitida |
| `call` / `reply` | mestre → anfitrião e volta | id do comando, método, argumentos; resultado ou erro em português |
| `watch` / `unwatch` | mestre → anfitrião | começar ou parar de receber o log de um agente |
| `presence` | os dois | andar, posição, pose, nome e aparência do boneco, até 5 por segundo |
| `ping` | os dois | a cada 15 s; 2 sem resposta derrubam a conexão |

- **Eventos aceitos:** `agent:*`, `permission:*`, `result:*` e `squads`. O resto não sai do anfitrião.
- **Sem repetição.** Cada comando leva um id. Se a rede cair e o mestre reenviar, o anfitrião devolve a mesma resposta em vez de contratar dois agentes.
- **Versões diferentes.** Se o protocolo for incompatível, a tela diz qual computador atualizar. Se faltar só uma função, ela aparece desligada, com o motivo.

## Situações difíceis

| Situação | O que acontece |
|---|---|
| A conexão cai | O agente continua. O mestre tenta de novo de 1 a 60 s e, ao voltar, recebe um `snapshot` novo |
| O resultado sai com o mestre desligado | Fica no anfitrião até alguém receber. O app já guarda resultados pendentes |
| Os dois respondem ao mesmo tempo | Vale a primeira resposta. O segundo vê "Já respondido no PC" |
| O PC dorme | Os agentes param. O pareamento sugere a cafeteira em "enquanto algum agente trabalha" |
| Ninguém entrou no Windows, ou entrou outra pessoa | O Tailscale do Windows roda por sessão. A tela ensina a ligar "Run unattended". O Agent Office ainda precisa estar aberto |
| A chave do Tailscale vence (180 dias por padrão) | A tela diz "Tailscale desconectado no PC", não "erro de conexão" |
| Mac e PC usam a mesma conta do Claude | Dividem o mesmo limite de 5 h. O seletor mostra o uso antes de delegar |
| Você fecha o app do mestre | Agentes remotos não seguram a saída |

## O código em dois computadores

O agente do PC mexe nos arquivos **do PC**. Para não trabalhar numa versão velha:

1. O app reconhece o mesmo projeto pelo endereço do `origin` no git, não pelo nome da pasta.
2. Antes de delegar, compara os commits. Se o PC está atrás, ou se o Mac tem commits não enviados, avisa.
3. O agente remoto trabalha numa cópia isolada (worktree), como hoje.
4. O trabalho volta por branch e PR. O app nunca copia pastas entre computadores.

O app avisa, mas não faz `git pull` nem `git push` sozinho.

## Interface

- **Elevador:** grupo por computador, com ponto de conexão. O térreo do PC entra como "Térreo · PC".
- **Placa do andar:** nome do computador ao lado do projeto. Uma faixa de cor no topo da tela diz onde você está.
- **Agente:** etiqueta com o computador. No painel, os botões que não valem à distância somem.
- **Novo agente e Delegar ticket:** campo "Onde": este computador ou o PC.
- **Cartão de permissão:** título com o computador ("Ada, no PC, quer rodar…").
- **Você no outro escritório:** seu boneco aparece com o seu nome e "do Mac".
- **Ticket delegado ao PC:** fica no quadro do Mac. O relatório volta para ele e ele vai para Revisão.

## Fora desta versão

- Mais de uma pessoa: os dois computadores são do mesmo dono no Tailscale.
- Um agente delegar sozinho para o outro computador.
- Quadro, bots, rotinas e CRM sincronizados.
- Ligar o PC à distância.
- Celular como mestre.

## Metas

| Tipo | Métrica | Meta |
|---|---|---|
| Valor | Do "Contratar" ao agente aparecer no andar remoto | ≤ 1 s, fora a criação da cópia |
| Qualidade | Mudança de status no PC até a tela do Mac, na mesma rede | ≤ 300 ms |
| Qualidade | Voltar da queda até a tela certa | ≤ 3 s com a rede de volta |
| Guarda | Comando aceito sem pareamento, nos testes de ataque | 0 |
| Guarda | Contratação duplicada por reenvio | 0 |
| Guarda | Queda de FPS com 1 computador pareado e 8 agentes remotos | ≤ 5% |
| Guarda | CPU do app parado, por estar pareado | ≤ 1 ponto a mais |

## Riscos

| Risco | Chance | Resposta |
|---|---|---|
| O `serve --tcp` não funcionar igual no Mac e no Windows | Baixa | Provado nas duas máquinas (ADR 0024). Reserva: caminho B |
| A porta continuar publicada depois que o app travar | Média | O app confere a porta ao abrir, e os dois lados se provam |
| Um método perigoso ficar remoto por engano | Baixa | Lista própria, mais um teste que falha se ela crescer sem revisão |
| Apps em versões diferentes | Alta | Versão do protocolo e lista de funções no `welcome` |
| Prompt malicioso num agente alcançar o outro computador | Média | Agente não delega entre computadores nesta versão |
| A tela supor que todo andar é local | Alta | `state.floors` primeiro, sem mudar comportamento |

## Decisões do dono (2026-12-30)

1. **Quem manda em quem?** O Mac manda no PC. O PC só vê o Mac.
2. **Responder permissões à distância?** Sim, só "Permitir" e "Negar". Entra na fase 2.
3. **De quem são os computadores?** Os dois, da mesma pessoa. Outra pessoa exige contas e papéis, que é outro projeto.

## Não verificado

- `serve --tcp` numa rede com os certificados HTTPS desligados. A rede testada já tinha o recurso ligado.
- Se a porta publicada volta depois de reiniciar o computador. A documentação diz que sim.
- O que aparece com a chave do Tailscale vencida ou com outra pessoa no Windows.
- A demora fora da mesma rede, pela internet ou por um relay.
- Volume de eventos ao vivo num escritório real. O número acima é do modo demo.

## Fontes

- [Tailscale Serve](https://tailscale.com/kb/1312/serve) e [referência do comando](https://tailscale.com/kb/1242/tailscale-serve)
- [Run unattended no Windows](https://tailscale.com/kb/1088/run-unattended)
- [Grants](https://tailscale.com/docs/reference/syntax/grants) e [política padrão](https://tailscale.com/kb/1018/acls)
- [CLI do Tailscale (`whois`, `serve`)](https://tailscale.com/kb/1080/cli)
- [Certificados HTTPS e registro público](https://tailscale.com/kb/1153/enabling-https)
