import type * as THREE from 'three'

/**
 * Names a built object for the 2D pixel-art view (pixel/): which catalog sprite stands in for
 * it (src/shared/pixel-catalog.json) and the few facts that pick the variant. Returns the object.
 */
export function px<T extends THREE.Object3D>(obj: T, key: string, data: Record<string, unknown> = {}): T {
  obj.userData.px = { key, ...data }
  return obj
}

/** A texture the 2D view must redraw every frame (screens, skies, boards). Returns it. */
export function live<T extends THREE.Texture>(tex: T): T {
  tex.userData.live = true
  return tex
}

/** Marks a piece that moves or toggles, with everything under it: the painter redraws it instead of baking it with the floor. Returns it. */
export function animated<T extends THREE.Object3D>(obj: T): T {
  obj.userData.animated = true
  return obj
}

/** The tag set by px(), if any. */
export function pxTag(obj: THREE.Object3D): ({ key: string } & Record<string, unknown>) | undefined {
  return obj.userData.px
}
