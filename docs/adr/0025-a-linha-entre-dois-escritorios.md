# 0025 — A linha entre dois escritórios

- **Status:** aceito (2026-12-30). Fase 1 do [plano](../prd/escritorios-pareados-plano.md): parear e ver.
- **Código:** `src/main/remote/`, `src/shared/remote.ts`, `src/shared/remote-view.ts`.
- **Antes deste:** [ADR 0024](0024-caminho-entre-escritorios-pareados.md), o caminho pelo Tailscale.

## Contexto

O ADR 0024 provou o caminho: `tailscale serve --tcp` na frente de uma porta em `127.0.0.1`. Faltava decidir o que passa por ele. A spec previa WebSocket com o pacote `ws`, um estado inicial e depois os eventos do escritório.

## Decisão

1. **TCP com quadros de tamanho conhecido, sem WebSocket.** O `serve --tcp` já entrega TCP puro. O WebSocket traria uma dependência e a porta que os navegadores sabem usar. Sem ele, uma página aberta no navegador não consegue nem começar a conversa.
2. **Cifra própria por cima do Tailscale.** A porta passa pelo processo do Tailscale nos dois computadores, e um programa local pode ocupar a porta de um app travado. Cada conexão troca chaves X25519 descartáveis e cifra tudo com AES-256-GCM. As assinaturas Ed25519 cobrem essa troca, então quem ficar no meio não lê, não muda e não reaproveita nada.
3. **O código de pareamento assina as chaves dos dois lados.** Os dois provam que sabem o código sem enviá-lo. Cada palpite conta antes da parte lenta (scrypt), e o quinto erro queima o código.
4. **Uma foto do que pode sair, e só as diferenças.** O anfitrião monta o que aquele computador pode ver e compara com o que já mandou. Assim, um andar escondido some do outro lado na hora, e um evento novo do app não vira remoto por acidente. Os campos são escolhidos um a um, com um teste que trava a lista.
5. **Um pareamento, duas chaves independentes.** "Mostrar aqui os andares dele" e "Deixar ele ver este escritório". Não há papel fixo de mestre: cada computador decide o que mostra.
6. **O escritório do outro fica separado na tela.** Vive em `PairedOffices`, fora de `agents`, `permissions` e `results`. O que soma gasto, enche a caixa de entrada ou responde a um pedido não enxerga esses agentes.

## Limites

| O quê | Quanto |
|---|---|
| Antes da prova | 4 KB por quadro, 5 s, 8 conexões ao mesmo tempo e 2 por endereço. A mais antiga dá lugar à nova. Quem ainda não disse o endereço espera em outra fila |
| Do convidado ao anfitrião | 64 KB por quadro, 60 mensagens a cada 10 s |
| Do anfitrião ao convidado | 16 MB por quadro. Um crédito de trabalho corta quem manda mensagens demais |
| Convidado que não lê | com 1 MB na fila, para de receber; depois de um minuto, cai |
| O que um escritório mostra | 200 agentes, 400 ajudantes, 6 MB de logos somados, cada logo um PNG de até 1024 × 1024 |
| Avisos do sistema | 6 por minuto, por computador |
| Código | 5 minutos, 5 tentativas, uma vez. 3 minutos para o anfitrião responder |
| Sinal de vida | `ping` a cada 15 s; 40 s em silêncio derrubam |
| Sem conexão | os andares do outro saem da tela em 20 s; nova tentativa de 1 a 60 s. Quem quebrou uma regra espera 60 s |

## Consequências

- Um protocolo próprio exige cuidado próprio. Mudar `wire.ts` pede revisão de segurança.
- A fase 2 acrescenta comandos nesta mesma linha. A lista do que o convidado pode dizer é fechada: hoje, "estou pronto" e "estou vivo".
- A atividade do agente viaja sem o conteúdo: "Rodando um comando", "Lendo uma página". Só uma lista fechada de frases sai (`farActivity`). Uma frase nova vira "Trabalhando" até alguém pensar nela. O texto de um erro também fica em casa, porque pode citar pasta, conta ou gasto.
- **WARNING:** o texto de um resultado que deu certo viaja como o agente escreveu, até 4.000 caracteres. Se o agente citar um segredo ali, ele aparece nos dois computadores. O mesmo vale para o nome da tarefa de cada ajudante. A saída é não marcar o andar.
- Um programa malicioso no próprio computador consegue atrapalhar a entrada de um par, forjando endereços na porta local. Não consegue entrar nem ler nada. Quem já roda programas ali pode fazer pior, então o risco fica aceito.
- A despedida diz o motivo: escritório fechando ou em pausa, ou pareamento que acabou. No segundo caso, os andares saem da tela na hora.
- Sem resposta, o app pergunta ao Tailscale se o outro computador está ligado. O Windows ignora a chamada a uma porta fechada, e sem a pergunta um app fechado pareceria um computador desligado.
- Pausar vale na hora: quem está vendo sai antes de a porta fechar, mesmo com um código na tela.
- Se a janela cair com andares de outro computador na tela, eles ficam fora por um minuto. Se cair de novo em dez minutos, só voltam quando a pessoa pedir.
- O app anota a porta antes de publicá-la e confere o dono antes de desligá-la. Fechar no meio não deixa porta esquecida, e a de outro programa fica como está.
- Sem nada pareado, o app não abre porta, não chama o Tailscale e não toca no cofre do sistema.
