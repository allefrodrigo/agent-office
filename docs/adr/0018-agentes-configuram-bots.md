# 0018 — Agentes do escritório configuram os bots do Chat

- **Status:** aceito (2026-12-11), na 0.4.0-beta.12.
- **Código:** `src/main/bots/mcp-admin.ts` (ferramentas), `src/main/bots/admin-policy.ts` (o que espera o sim), `test/bots-admin.test.ts`.
- **Spec:** [chat-de-bots.md](../prd/chat-de-bots.md), "Pedir a um agente".

## Contexto

Configurar um bot pelas telas dá trabalho: o formulário tem muitos campos, "Duplicar" não traz as automações e não troca o nome, e cada agenda é outro formulário. O usuário quer pedir a um agente "cria um bot, copia, renomeia, liga um cron", como já pede tickets.

O risco: um bot roda sozinho, no horário, na conta do Claude da pessoa. Um agente que leu algo hostil (uma página, um arquivo, um ticket) pode tentar criar um bot em "Automático", sem pedir antes de enviar ou apagar, e ligar uma agenda. Isso vira um jeito de rodar comandos depois, sem ninguém olhando.

## Decisão

1. **Ferramentas no servidor `office`.** Nove ferramentas `bot*` (listar, ler, criar, mudar, copiar, apagar, agenda, evento, pausar ou apagar automação). Elas chamam o mesmo `botsApi`, o `RoutineScheduler` e o `BotTriggers` das telas, e passam pelas mesmas checagens (`cleanBotDraft`, `cleanRoutineDraft`, `cleanBotTriggerDraft`). Erros voltam como o texto do formulário.
2. **Só para agentes que não são bots.** `BotTools.setAdmin` só entrega o conjunto quando `AgentSummary.bot` está vazio. Um bot nunca cria, copia nem solta outro bot.
3. **O que dá poder espera o sim.** `powerChanges` compara o bot antes e depois e devolve uma linha por motivo:
   - modo que pede menos (Planejar < Pedir permissão < Aceitar edições < Automático);
   - ação sensível que deixa de pedir;
   - mais conexões MCP;
   - sair da worktree própria;
   - pasta no Térreo fora dos andares e da pasta do agente, comparando caminhos reais: um link simbólico dentro de um andar que aponta para fora conta como fora, e um caminho que não dá para ler também (a pasta é gravada já como caminho real);
   - outras contas do Claude;
   - teto de gasto maior, ou sem teto;
   - função nova para um bot que não pede tudo.
   Tarefa nova de agenda ou evento num bot que não pede tudo (`taskNeedsYes`) e qualquer apagar também esperam.
4. **A ferramenta pede, não o `canUseTool`.** As ferramentas do `office` passam sem cartão (`askPlayer`), e um agente em "Automático" nem chega ao `canUseTool`. Por isso a própria ferramenta chama `manager.requestDecision` e espera a resposta. O cartão não oferece "Sempre permitir". Um "Não" deixa tudo como estava.
5. **Base da criação é a galeria.** Criar de um modelo com os ajustes do próprio modelo não pede nada: é o mesmo que clicar na galeria.
6. **Cópias com automações pausadas.** Como em "Duplicar" das rotinas: duas cópias nunca começam a rodar juntas de surpresa. O agente retoma com `bot_automation_update`.
7. **O sim não se divide em passos (revisão de 2026-12-14, beta.13).** Enquanto o bot pede tudo, o agente muda função e tarefas sem cartão. Por isso o cartão que faz o bot deixar de pedir tudo (em `bot_update` e `bot_duplicate`) mostra a função e a tarefa de cada automação que ele passa a rodar assim. Retomar uma automação com tarefa própria num bot que não pede tudo também espera o sim. `bot_schedule_save` só muda agenda do próprio bot: com o id de outro, ela mudava de dono, com a tarefa junto e sem pedir nada.
8. **Religar e esperar também contam (segunda revisão, 2026-12-14, beta.14).** Religar uma automação com tarefa própria pelo salvar (`enabled: true` em `bot_schedule_save` ou `bot_trigger_save`) pede o sim como o `resume` (`automationNeedsYes`). `bot_trigger_save` também só muda evento do próprio bot. E o sim cobre só as linhas que o cartão mostrou: em `bot_update` e `bot_duplicate`, o bot é lido de novo depois da resposta, e se aparece uma linha que não estava no cartão (função ou tarefa mudada por outra chamada enquanto ele esperava), nada é salvo.
9. **O cartão mostra o texto inteiro (terceira revisão, 2026-12-28, 0.5.1).** Antes, função e tarefas eram cortadas em 300 letras, e a função nova e o bot criado solto não mostravam texto nenhum: o sim liberava o que a pessoa não via. Agora `cardText` põe o texto completo, avisa o tamanho quando passa de 300 letras, tira linhas vazias que empurrariam o fim para fora da vista e marca caracteres invisíveis com `�`. A segunda leitura depois da resposta vale também para agenda, evento e retomada.

## Consequências

- Mudar nome, linha, função de bot guardado, modelo, esforço, cor, agenda e evento é direto. Só o que solta o bot para o cartão.
- Toda conversa de agente comum ganha as nove ferramentas no contexto (algumas centenas de tokens cada, em cache).
- A memória (`memoria.md`) de outro bot fica fora: o agente não lê nem grava.
