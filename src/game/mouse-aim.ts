import * as THREE from 'three'
import type { InputActions } from '../sim/types'
import type { Game } from './context'

const aimRay = new THREE.Raycaster()
const aimScreen = new THREE.Vector2()
const aimGround = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
const aimSpot = new THREE.Vector3()

/**
 * Aiming with the mouse (computer): while a pass or shot is charged, and on release, the ball goes
 * towards the spot on the field under the mouse pointer. The body keeps facing where it runs; the
 * stick and the arrow show the aim. It goes through the same aim input as the right stick on a
 * controller (also to the host online). Running stays on the keys, and keyboard-only play (mouse
 * untouched) is unchanged.
 */
export function aimWithMouse(g: Game, a: InputActions): void {
  const match = g.match
  match.mouseAim = null
  const striking = a.pass || a.passHeld || a.passReleased || a.shoot || a.shootHeld || a.shootReleased
  if (!striking || a.device !== 'keyboard') return
  const pointer = g.controls.aimPointer()
  if (!pointer) return
  const rect = g.canvas.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  aimScreen.set(((pointer.x - rect.left) / rect.width) * 2 - 1, -((pointer.y - rect.top) / rect.height) * 2 + 1)
  aimRay.setFromCamera(aimScreen, g.camera.camera)
  if (!aimRay.ray.intersectPlane(aimGround, aimSpot)) return
  const me = match.players[match.controlled]
  const dx = aimSpot.x - me.x
  const dz = aimSpot.z - me.z
  const d = Math.hypot(dx, dz)
  // Pointing at the player themselves gives no direction: keep where they face.
  if (d < 0.5) return
  // Into the camera's frame, as a stick would give it (the sim turns it back with the same basis).
  const b = g.camera.basis
  a.aimX = (dx * b.rightX + dz * b.rightZ) / d
  a.aimY = (dx * b.fwdX + dz * b.fwdZ) / d
  a.aimActive = true
  // For drawing: the stick and the arrow turn towards it, the body keeps running.
  match.mouseAim = Math.atan2(dz, dx)
}
