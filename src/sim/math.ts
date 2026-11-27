export function clamp(v: number, a: number, b: number): number {
  return Math.max(a, Math.min(b, v))
}

export function hypot(x: number, z: number): number {
  return Math.hypot(x, z)
}

export function facingOf(x: number, z: number): number {
  return Math.atan2(z, x)
}

export function wrapAngle(d: number): number {
  let a = d
  while (a > Math.PI) a -= Math.PI * 2
  while (a < -Math.PI) a += Math.PI * 2
  return a
}
