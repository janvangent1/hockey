/*
 * The faces of the people round the field: the spectators (stands.ts) and the people along the
 * side-line (sideline.ts), drawn by their shaders on the low-poly heads.
 */

/**
 * In metres from the nose tip (props.ts markFace): the eyes, the eyebrows and the mouth as soft
 * ovals [side, up, half width, half height]. Far off, where they are smaller than a pixel, they fade.
 */
const FACE = { eye: [0.031, 0.035, 0.0125, 0.0062], brow: [0.032, 0.0525, 0.0165, 0.0038], mouth: [0, -0.034, 0.023, 0.0042] }
const FACE_EYE = [0.035, 0.025, 0.02]
const glsl = (v: number[]) => v.map((x) => x.toFixed(5)).join()

/**
 * WebGPU: `colour` with the face drawn on it. `base` is the shaded skin, `part` the aPart
 * attribute and `code` its part number.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function withFace(T: any, colour: any, base: any, part: any, code: any): any {
  // Only on the skin (a varying: per pixel the part number would blend).
  const face = T.varying(T.vec3(part.z, part.w, T.select(code.lessThan(1), 1, 0)))
  const pixel = T.max(T.fwidth(face.y), 0.0005)
  const oval = ([x, y, w, h]: number[]) => {
    const d = T.length(T.vec2(T.abs(face.x).sub(x).div(pixel.add(w)), face.y.sub(y).div(pixel.add(h))))
    // Widened by a pixel for a soft edge, and as much fainter.
    return T.smoothstep(1, 0.55, d).mul(T.div(h, pixel.mul(0.7).add(h))).mul(face.z)
  }
  let c = T.mix(colour, base.mul(T.vec3(0.62, 0.34, 0.32)), oval(FACE.mouth))
  c = T.mix(c, T.varying(T.attribute('aHair', 'vec3')).mul(0.8), oval(FACE.brow).mul(0.85))
  return T.mix(c, T.vec3(...FACE_EYE), oval(FACE.eye))
}

/** WebGL: the same. The varyings (both shaders), what the vertex shader sets (it has `code`), and the pixel's part. */
export const FACE_VARYINGS = 'varying vec3 vFace; varying vec3 vBrow;'
export const FACE_VERTEX = 'vFace = vec3(aPart.zw, code < 1.0 ? 1.0 : 0.0); vBrow = aHair * 0.8;'
export const FACE_FRAGMENT = `
  float faceOval(vec4 o, float pixel) {
    float d = length(vec2((abs(vFace.x) - o.x) / (o.z + pixel), (vFace.y - o.y) / (o.w + pixel)));
    return (1.0 - smoothstep(0.55, 1.0, d)) * o.w / (o.w + 0.7 * pixel) * vFace.z;
  }
  vec3 withFace(vec3 c, vec3 base) {
    float pixel = max(fwidth(vFace.y), 0.0005);
    c = mix(c, base * vec3(0.62, 0.34, 0.32), faceOval(vec4(${glsl(FACE.mouth)}), pixel));
    c = mix(c, vBrow, faceOval(vec4(${glsl(FACE.brow)}), pixel) * 0.85);
    return mix(c, vec3(${glsl(FACE_EYE)}), faceOval(vec4(${glsl(FACE.eye)}), pixel));
  }`
