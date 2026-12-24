# 0019 — O escritório é só 2D

- **Status:** aceito (2026-12-24), na 0.5.0.
- **Código:** `src/renderer/src/pixel/` (quem desenha), `src/renderer/src/world/` (a planta), `src/shared/video.ts` (Configurações → Vídeo).

## Contexto

O escritório tinha dois visuais: o isométrico 3D (WebGL, sombras e pós-processamento), que era o padrão, e o 2D em pixel art. A arte nova da 0.4.0 saiu para o 2D, e é nele que o app é usado e testado. Manter os dois dobrava cada mudança de tela e deixava como padrão o visual menos testado.

## Decisão

1. **Sai o 3D.** Vão embora o motor WebGL, as sombras, a fusão de malhas, o raio-x 3D, o tamanho do pixel e a opção Visual. As telas que mudavam conforme o visual ficam com a versão do 2D.
2. **A planta continua em three.js.** O 2D lê a posição e as peças de cada móvel (`world/`) para desenhar paredes, painéis e o que não tem sprite, e para saber onde se clica. Isso é só geometria: nada chega à placa de vídeo.
3. **Ajustes antigos são ignorados.** `view`, `shadows`, `shadowMapSize` e `pixelSize` de um `office.json` antigo são descartados. Quem usava o 3D abre em 2D, sem aviso nem perda do resto.

## Consequências

- O pacote da interface encolhe cerca de 730 KB, e o app não abre contexto WebGL.
- Economia (na bateria ou à mão) passa a ser só limite de 30 fps e efeitos reduzidos.
- Marcas que só o 3D lia (sombra por peça, `disposeTree`) ficam no código sem efeito; podem sair aos poucos.
