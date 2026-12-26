# 0021 — Liberar RAM e CPU pelo que dá para desligar

- **Status:** proposto (2026-12-26).
- **Código:** `src/main/machine.ts`, `sleep` em `src/main/agents/office.ts`, `src/renderer/src/ui/free.ts`, `test/machine.test.ts`.
- **Guia:** [Liberar RAM](../guias/agentes-maquina-e-github.md#liberar-ram) e [Liberar CPU](../guias/agentes-maquina-e-github.md#liberar-cpu).

## Contexto

O painel mostrava CPU e RAM, mas não o que fazer quando apertavam. Cada agente parado mantém um processo `claude` aberto, com os servidores MCP dele, à espera da próxima mensagem.

## Decisão

1. **Pôr para dormir fecha o CLI, não dispensa o agente.** A conversa está no disco, e a próxima mensagem a retoma. Só dorme quem está parado, sem ajudantes, tarefas em segundo plano ou comando do usuário rodando.
2. **Sem botão de limpar cache.** O macOS já devolve essa memória quando precisa, e o `purge` pede senha de administrador para um ganho que não dura.
3. **CPU tem ações próprias.** Agente parado quase não usa CPU. Entram o modo Economia da cena, que já existia, e interromper quem trabalha.
4. **Fechar um app é pedir, não matar.** O pedido vai por AppleScript, como ⌘Q, para o app poder perguntar sobre o que não foi salvo. Só vale para apps de `/Applications` e `~/Applications` abertos naquele momento, e o caminho vai como argumento, nunca dentro do script.
5. **Nada é automático.** O que interrompe trabalho ou fecha apps pede confirmação. Processos sem dono param um a um, e servidores também pedem confirmação, porque podem estar em uso.
6. **As barras dos itens comparam entre si.** Na escala do computador inteiro, quase todas pareceriam vazias. A porcentagem ao lado é a do computador.

## Consequências

- Uma permissão "Sempre permitir" dada só na sessão pode ser pedida de novo quando o agente acorda.
- No primeiro app fechado, o macOS pede autorização de Automação.
- No Windows não há tabela de processos: os agentes aparecem sem números, e apps e processos sem dono não aparecem.
- No Linux, o `%cpu` do `ps` é a média desde o início do processo, não a dos últimos instantes.
- A leitura do `ps` e o sono têm testes com dados simulados. Falta conferir, no app instalado, fechar um app e pôr um agente real para dormir.
