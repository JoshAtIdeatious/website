import * as THREE from "three";

/** Infinite-feeling ground grid on the XY plane with minor/major lines and red/green axes. */
export class Grid extends THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  constructor() {
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uMinor: { value: 1 },
        uMajor: { value: 10 },
        uCenter: { value: new THREE.Vector2() },
        uFade: { value: 400 },
        uColor: { value: new THREE.Color("#5b6573") },
        uOpacity: { value: 1 },
      },
      vertexShader: `
        varying vec3 vWorld;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        varying vec3 vWorld;
        uniform float uMinor, uMajor, uFade, uOpacity;
        uniform vec2 uCenter;
        uniform vec3 uColor;
        float line(vec2 p, float size, float width) {
          vec2 q = p / size;
          vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q);
          return 1.0 - min(min(g.x, g.y) / width, 1.0);
        }
        void main() {
          vec2 p = vWorld.xy;
          vec2 dq = fwidth(p / uMinor);
          float minorFade = 1.0 - smoothstep(0.12, 0.35, max(dq.x, dq.y));
          vec2 dM = fwidth(p / uMajor);
          float majorFade = 1.0 - smoothstep(0.2, 0.5, max(dM.x, dM.y));
          float minor = line(p, uMinor, 1.0) * 0.22 * minorFade;
          float major = line(p, uMajor, 1.2) * 0.5 * max(majorFade, 0.35);
          float dist = length(p - uCenter);
          float fade = 1.0 - smoothstep(uFade * 0.35, uFade, dist);
          vec3 col = uColor;
          float a = max(minor, major);
          vec2 axw = abs(p) / fwidth(p);
          float xAxis = 1.0 - min(axw.y / 1.6, 1.0);
          float yAxis = 1.0 - min(axw.x / 1.6, 1.0);
          if (xAxis > 0.01) { col = mix(col, vec3(0.86, 0.23, 0.2), xAxis); a = max(a, xAxis * 0.85); }
          if (yAxis > 0.01) { col = mix(col, vec3(0.2, 0.68, 0.3), yAxis); a = max(a, yAxis * 0.85); }
          gl_FragColor = vec4(col, a * fade * uOpacity);
          if (gl_FragColor.a < 0.003) discard;
        }`,
    });
    super(new THREE.PlaneGeometry(1, 1), mat);
    this.renderOrder = -1;
    this.frustumCulled = false;
  }

  update(center: THREE.Vector3, distance: number, snap: number) {
    const size = Math.max(200, distance * 6);
    this.scale.set(size, size, 1);
    this.position.set(center.x, center.y, 0);
    const u = this.material.uniforms;
    u.uCenter.value.set(center.x, center.y);
    u.uFade.value = size * 0.5;
    // Minor spacing follows the snap setting up close and steps up by tens as you zoom out (1 mm for small
    // parts … 100 mm lines with 1 m majors around a boat), so the grid never turns into a grey haze.
    const decade = Math.pow(10, Math.floor(Math.log10(Math.max(distance, 1) / 40)));
    const minor = Math.max(snap > 0 ? snap : 1, decade);
    u.uMinor.value = minor;
    u.uMajor.value = minor >= 10 ? 100 : minor * 10;
  }
}
