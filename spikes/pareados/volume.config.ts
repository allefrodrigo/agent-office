import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

// Spike S-2: npx vitest run --config spikes/pareados/volume.config.ts
export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared'), electron: resolve('test/mocks/electron.ts') } },
  test: { environment: 'node', include: ['spikes/pareados/volume.test.ts'], testTimeout: 90_000 },
})
