import * as THREE from 'three'

/*
 * Wet players in the rain: their kits and skin turn a little darker and shinier, as soaked cloth
 * and wet skin do. Done from outside the player models (one pass over the scene's skinned meshes
 * now and then), so the models themselves need not know about the weather. The original values
 * are kept, so a dry match brings them back.
 */

const original = new Map<THREE.MeshStandardMaterial, { roughness: number; color: THREE.Color }>()

/** Wet (or dry again) every skinned player model in the scene. Cheap enough to call every second. */
export function wetPlayers(scene: THREE.Object3D, wet: boolean): void {
  if (!wet && original.size === 0) return
  scene.traverse((o) => {
    if (!(o as THREE.SkinnedMesh).isSkinnedMesh) return
    const mats = (o as THREE.SkinnedMesh).material
    for (const m of Array.isArray(mats) ? mats : [mats]) {
      const std = m as THREE.MeshStandardMaterial
      if (!std.isMeshStandardMaterial) continue
      let base = original.get(std)
      if (!base) {
        if (!wet) continue
        base = { roughness: std.roughness, color: std.color.clone() }
        original.set(std, base)
      }
      // Soaked cloth: darker, with a soft sheen; wet skin shines.
      std.roughness = wet ? Math.max(0.24, base.roughness * 0.6) : base.roughness
      std.color.copy(base.color)
      if (wet) std.color.multiplyScalar(0.85)
    }
  })
  if (!wet) original.clear()
}
