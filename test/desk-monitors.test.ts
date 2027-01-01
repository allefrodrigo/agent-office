import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { deskMonitors } from '../src/renderer/src/world/desk-setups'

describe('monitores das mesas (clique que abre a tela do agente)', () => {
  it('toda mesa tem ao menos um monitor, em cima dela e dentro da largura', () => {
    for (let i = 0; i < 24; i++) {
      const monitors = deskMonitors(i)
      expect(monitors.length).toBeGreaterThan(0)
      for (const c of monitors.flat()) {
        expect(Math.abs(c.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(c.z)).toBeLessThanOrEqual(0.5)
        expect(c.y).toBeGreaterThan(0.76)
        expect(c.y).toBeLessThan(1.7)
      }
    }
  })

  it('os cantos ficam onde o monitor girado está', () => {
    // the same turn the monitor gets in workstation.ts: rotation.y = yaw
    const [a, b] = deskMonitors(0)[0]
    const m = new THREE.Object3D()
    m.position.set(-0.38, 0, -0.2)
    m.rotation.y = 0.18
    m.updateMatrixWorld()
    const at = m.localToWorld(new THREE.Vector3(0.41, 0, 0))
    expect(b.x).toBeCloseTo(at.x)
    expect(b.z).toBeCloseTo(at.z)
    expect(a.x).toBeLessThan(b.x)
  })
})
