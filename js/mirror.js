// Mirror reflections on water: the scene is drawn once more, mirrored in the water plane nearest
// the view, at reduced resolution, and water samples that picture where it faces the camera. One
// plane at a time; water at other heights keeps the sky reflection. Geometry below the plane is
// cut away with an oblique near plane, as in three.js's Reflector.
import * as THREE from 'three';

// Shared with the water materials in world.js.
export const mirrorUniforms = {
  uMirror: { value: null },
  uMirrorMatrix: { value: new THREE.Matrix4() },
  uMirrorY: { value: -1e9 },
  uMirrorOn: { value: 0 },
};

const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const N = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3(), _c = new THREE.Vector3(), _view = new THREE.Vector3(), _look = new THREE.Vector3();
const _t = new THREE.Vector3(), _rot = new THREE.Matrix4(), _q = new THREE.Vector4(), _clip = new THREE.Vector4();
const _plane = new THREE.Plane(), _size = new THREE.Vector2();

export class WaterMirror {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.camera = new THREE.PerspectiveCamera();
    mirrorUniforms.uMirror.value = this.target.texture;
  }

  off() {
    mirrorUniforms.uMirrorOn.value = 0;
  }

  // Draws the reflection in the horizontal plane at height y, leaving out `hide` (the water
  // itself, rain, grass, cursors). `scale` is the share of the screen resolution.
  render(scene, camera, y, hide, scale) {
    const r = this.renderer;
    r.getDrawingBufferSize(_size);
    const w = Math.max(1, Math.round(_size.x * scale)), h = Math.max(1, Math.round(_size.y * scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    _c.setFromMatrixPosition(camera.matrixWorld);
    _p.set(_c.x, y, _c.z);
    _view.subVectors(_p, _c).reflect(N).negate().add(_p);
    _rot.extractRotation(camera.matrixWorld);
    _look.set(0, 0, -1).applyMatrix4(_rot).add(_c);
    _t.subVectors(_p, _look).reflect(N).negate().add(_p);
    const v = this.camera;
    v.position.copy(_view);
    v.up.set(0, 1, 0).applyMatrix4(_rot).reflect(N);
    v.lookAt(_t);
    v.far = camera.far;
    v.updateMatrixWorld();
    v.projectionMatrix.copy(camera.projectionMatrix);
    mirrorUniforms.uMirrorMatrix.value.copy(BIAS).multiply(v.projectionMatrix).multiply(v.matrixWorldInverse);

    // Oblique near plane on the water surface (Lengyel), so nothing under the water shows.
    _plane.setFromNormalAndCoplanarPoint(N, _p).applyMatrix4(v.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const e = v.projectionMatrix.elements;
    _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    e[2] = _clip.x;
    e[6] = _clip.y;
    e[10] = _clip.z + 1;
    e[14] = _clip.w;
    v.projectionMatrixInverse.copy(v.projectionMatrix).invert();

    const shown = hide.filter((o) => o?.visible);
    for (const o of shown) o.visible = false;
    const prev = r.getRenderTarget();
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, v);
    r.setRenderTarget(prev);
    for (const o of shown) o.visible = true;
    mirrorUniforms.uMirrorY.value = y;
    mirrorUniforms.uMirrorOn.value = 1;
  }
}
