// Rain streaks around the camera, and the odd lightning flash in a thunderstorm. Each drop is fixed
// in the world and wraps around a box that follows the camera, so moving doesn't drag the rain
// along. The box grows with the viewing distance so rain still reads when zoomed out.
import * as THREE from 'three';

const DROPS = 9000;
const FALL = new THREE.Vector3(1.4, -9, 0.7); // metres per second, with a little wind

export class Rain {
  constructor() {
    const seed = new Float32Array(DROPS * 6);
    const end = new Float32Array(DROPS * 2);
    for (let i = 0; i < DROPS; i++) {
      const x = Math.random(), y = Math.random(), z = Math.random();
      seed.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    geo.setAttribute('end', new THREE.BufferAttribute(end, 1));
    this.uniforms = {
      uTime: { value: 0 },
      uBox: { value: 60 },
      uEye: { value: new THREE.Vector3() },
      uAmount: { value: 0 },
      uFall: { value: FALL },
      uColor: { value: new THREE.Color(0xc8d2dc) },
    };
    this.mesh = new THREE.LineSegments(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float end;
        uniform float uTime, uBox, uAmount;
        uniform vec3 uEye, uFall;
        void main() {
          vec3 p = position * uBox + uFall * mod(uTime, 1000.0);
          p = uEye + mod(p - uEye, uBox) - uBox * 0.5;
          // Streaks lengthen with the box, so distant rain still shows as lines.
          p -= uFall * 0.09 * (uBox / 60.0) * end;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
          // Lighter rain shows only a share of the drops.
          if (fract(position.x * 91.7 + position.z * 37.3) > uAmount) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        void main() {
          gl_FragColor = vec4(uColor, 0.32);
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.storm = false;
    this.nextFlash = 0;
    this.flashAt = -1e9;
  }

  get active() {
    return this.mesh.visible;
  }

  // amount 0..1 (share of drops falling); storm adds lightning; colour follows the sky's light.
  setWeather(amount, storm, light) {
    this.uniforms.uAmount.value = amount;
    this.mesh.visible = amount > 0;
    this.storm = storm && amount > 0;
    this.uniforms.uColor.value.copy(light).multiplyScalar(0.85).addScalar(0.05);
  }

  // Moves the box with the camera. Returns the lightning flash strength now, 0..1.
  update(now, eye, distance) {
    if (!this.mesh.visible) return 0;
    const u = this.uniforms;
    u.uTime.value = now / 1000;
    u.uEye.value.copy(eye);
    u.uBox.value = THREE.MathUtils.clamp(distance * 0.5, 40, 300);
    if (!this.storm) return 0;
    if (now > this.nextFlash) {
      this.flashAt = now;
      this.nextFlash = now + 6000 + Math.random() * 14000;
    }
    // A double flicker over a quarter of a second.
    const k = (now - this.flashAt) / 250;
    if (k > 1) return 0;
    return Math.max(0, Math.sin(k * Math.PI * 2.5)) * (1 - k);
  }
}
