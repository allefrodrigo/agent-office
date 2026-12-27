# 0023 — Duplicar um agente e chamar de volta quem já trabalhou

- **Status:** proposto (2026-12-27).
- **Código:** `duplicate` em `src/main/agents/office.ts`, `copySession` em `src/main/sessions.ts`, `src/main/agent-history.ts`, `src/main/ipc/sessions.ts`, `test/agent-history.test.ts`.
- **Guia:** [Duplicar um agente](../guias/agentes-maquina-e-github.md#duplicar-um-agente).

## Contexto

Com um agente ocupado, começar outra tarefa parecida exigia contratar outro e repetir as escolhas. E um agente dispensado só voltava por quem achasse a sessão dele na Central de resume, sem nome nem aparência.

## Decisão

1. **A conversa é copiada no disco.** `forkSession` do SDK cria outra sessão com as mensagens gravadas até ali. É local, não gasta tokens e não toca no processo do original, que pode estar trabalhando.
2. **A cópia com conversa fica na pasta do original.** O Claude Code guarda cada conversa pela pasta em que ela roda. Uma worktree nova não acharia a conversa.
3. **Worktree dividida não é apagada.** Dispensar um dos dois mantém a pasta enquanto o outro trabalha nela.
4. **A cópia de um bot é outro bot.** Usa o mesmo "Duplicar" do Chat e já chama o agente dele.
5. **O histórico sai do livro de custos.** Ele já guarda quem foi cada agente depois que sai, e as trocas de conta dizem qual foi a última conversa. Nada novo é gravado.
6. **Quem volta mantém o id.** O gasto, o teto por agente e o histórico continuam do mesmo agente.

## Consequências

- "Sem pedir nada" não é copiado nem volta: precisa ser escolhido de novo, como na Central de resume.
- Na primeira mensagem, a cópia com conversa relê tudo o que já foi dito, e isso é cobrado.
- Quem saiu sem nunca ter recebido uma tarefa não está no livro e não aparece.
- A cópia da conversa é testada com o SDK real sobre uma conversa inventada. Falta conferir com um agente trabalhando de verdade.
