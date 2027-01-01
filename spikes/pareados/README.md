# Spikes S-1 e S-2 — Escritórios pareados

Respondem à fase 0 do [plano](../../docs/prd/escritorios-pareados-plano.md). Decisão no [ADR 0024](../../docs/adr/0024-caminho-entre-escritorios-pareados.md).

## S-1 — O caminho do Tailscale

Eco por WebSocket em `127.0.0.1`, publicado com `tailscale serve --tcp`. Mac (Tailscale 1.104, instalação avulsa) e Windows 11 (1.102), na mesma rede Wi‑Fi, conexão direta.

| Medida | Mac → Windows | Windows → Mac |
|---|---|---|
| Conectar | 23 a 53 ms | 68 ms |
| Ida e volta, 700 B | 6,7 ms (p95 15,4) | 5,8 ms (p95 11,3) |
| Ida e volta, 64 KB | 15,9 ms (p95 39,1) | 17,5 ms (p95 86,8) |
| 5 MB, ida e volta | 0,8 s | 1,0 s |
| 30 minutos parado, `ping` a cada 15 s | 120 de 120 respostas, nenhuma queda | 120 de 120 respostas, nenhuma queda |
| Demora do `ping` parado | 11 ms (p95 69, máx. 129) | 17 ms (p95 115, máx. 445) |
| Ida e volta, 700 B, depois dos 30 minutos | 7,4 ms | 5,5 ms |

As quatro primeiras linhas do sentido Windows → Mac foram medidas com o Windows a quase 100% de CPU, por causa de um antivírus.

| Teste de segurança | Resultado |
|---|---|
| Conexão com `Origin` (página de navegador) | recusada, 403 |
| Portas pelo endereço da rede local | fechadas |
| Outro aparelho da mesma rede Tailscale | **alcança a porta** |
| IP de origem forjado, vindo pela rede | recusado, 400 |
| IP de origem forjado, por um programa do mesmo computador | **aceito** |

Com a porta publicada e o programa fechado, o cliente conecta e cai logo em seguida, com `socket hang up`.

Reproduzir, em cada computador:

```
npm install
node server.mjs 47611 60
tailscale serve --bg --tcp=47610 --proxy-protocol=2 tcp://127.0.0.1:47611
node client.mjs <outro-computador> 47610 1800     # no outro lado; o último número são os segundos parado
tailscale serve --tcp=47610 off                   # no fim, sempre
```

## S-2 — Volume de eventos

`VOLUME_OUT=saida.json npx vitest run --config spikes/pareados/volume.config.ts`, 8 agentes do modo demo, 45 s, sem abrir o app.

| | Média | Pico em 1 s |
|---|---|---|
| Eventos | 5,9 | 37 (na partida) |
| Bytes | 3,3 KB | 11,2 KB |

`agent:upsert` tem 1.008 bytes, `agent:log` 217, `agent:sublog` 395. O estado dos 8 agentes tem 4,7 KB.

Em 60 conversas reais, contando só o ritmo, um agente faz 0,18 passo por segundo ativo e 9 no pior segundo. Com 8 agentes no pior segundo ao mesmo tempo e linhas de log no tamanho máximo de 1.200 caracteres, a conta dá cerca de 160 KB/s. O caminho levou 10 MB/s.
