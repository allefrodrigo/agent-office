import * as THREE from 'three'

// Which monitors each desk has and where. Only numbers, no drawing: the desk (workstation.ts) builds
// them, and the game (game/computers.ts) finds the one under the mouse.

/** Height of the desk top. */
export const TOP = 0.76
/** Height of the monitor over the desk. */
export const STAND = 0.16

export type Setup = 'single' | 'dual' | 'ultrawide' | 'laptop' | 'portrait'
const SETUPS: Setup[] = ['dual', 'single', 'ultrawide', 'laptop', 'portrait', 'dual', 'single', 'laptop', 'ultrawide', 'portrait']

/** The setup of desk number `index`. */
export const setupOf = (index: number): Setup => SETUPS[index % SETUPS.length]

/** The monitors of each setup, from the desk's center. The first is the agent's own; `extra` ones only scroll code. */
export const SCREENS: Record<Setup, { w: number; h: number; x: number; z: number; yaw?: number; extra?: boolean }[]> = {
  single: [{ w: 0.95, h: 0.55, x: 0, z: -0.22 }],
  dual: [
    { w: 0.82, h: 0.48, x: -0.38, z: -0.2, yaw: 0.18 },
    { w: 0.82, h: 0.48, x: 0.44, z: -0.2, yaw: -0.22, extra: true },
  ],
  ultrawide: [{ w: 1.45, h: 0.48, x: 0, z: -0.24 }],
  laptop: [{ w: 0.82, h: 0.48, x: -0.25, z: -0.22, yaw: 0.08 }],
  portrait: [
    { w: 0.82, h: 0.48, x: -0.3, z: -0.22, yaw: 0.1 },
    { w: 0.36, h: 0.62, x: 0.55, z: -0.18, yaw: -0.3, extra: true },
  ],
}

/**
 * The four corners of each monitor of desk number `index` (the number given to `workstation`),
 * from the desk's center: what a click on the screen is tested against. The agent's own comes first.
 */
export function deskMonitors(index: number): THREE.Vector3[][] {
  return SCREENS[setupOf(index)].map(({ w, h, x, z, yaw = 0 }) =>
    [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].map(([along, up]) => new THREE.Vector3(x + along * Math.cos(yaw), TOP + STAND + up, z - along * Math.sin(yaw))),
  )
}
