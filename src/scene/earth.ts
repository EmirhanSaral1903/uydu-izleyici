import * as THREE from 'three';
import { WGS84_A, WGS84_B } from '../core/footprint';
import { DEG } from '../core/orbit';

/** Sahne birimi: 1000 km. Eksenler: ECEF (x, y, z) -> sahne (x, z, -y). */
export const UNIT = 1000;

/** Doku enlemi jeodezik olduğundan küre yerine gerçek WGS84 elipsoidi kurulur. */
function ellipsoidGeometry(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 192, 96);
  const { position, normal, uv } = g.attributes as Record<string, THREE.BufferAttribute>;
  const e2 = 1 - (WGS84_B / WGS84_A) ** 2;
  for (let i = 0; i < position!.count; i++) {
    const lat = (uv!.getY(i) - 0.5) * 180 * DEG;
    const lon = (uv!.getX(i) - 0.5) * 360 * DEG;
    const N = WGS84_A / Math.sqrt(1 - e2 * Math.sin(lat) ** 2);
    const [cl, sl, co, so] = [Math.cos(lat), Math.sin(lat), Math.cos(lon), Math.sin(lon)];
    position!.setXYZ(i, (N * cl * co) / UNIT, (N * (1 - e2) * sl) / UNIT, (-N * cl * so) / UNIT);
    normal!.setXYZ(i, cl * co, sl, -cl * so);
  }
  return g;
}

export function createEarth(maxAnisotropy: number) {
  const loader = new THREE.TextureLoader();
  const load = async (name: string, srgb: boolean): Promise<THREE.Texture> => {
    const t = await loader.loadAsync(`${import.meta.env.BASE_URL}textures/${name}.webp`);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = maxAnisotropy;
    t.wrapS = THREE.RepeatWrapping;
    return t;
  };
  const blank = (): THREE.Texture => {
    const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  };
  const uniforms = {
    uDay: { value: blank() },
    uNight: { value: blank() },
    uTopo: { value: blank() },
    uWater: { value: blank() },
    uSun: { value: new THREE.Vector3(1, 0, 0) },
    uSat: { value: new THREE.Vector3() },
    uSinMinEl: { value: 0 },
    uFoot: { value: 0 },
    uFootColor: { value: new THREE.Color('#9dc8f7') },
  };
  const earth = new THREE.Mesh(
    ellipsoidGeometry(),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying vec3 vN; varying vec3 vP;
        void main() {
          vUv = uv; vN = normal; vP = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uDay, uNight, uTopo, uWater;
        uniform vec3 uSun, uSat, uFootColor;
        uniform float uSinMinEl, uFoot;
        varying vec2 vUv; varying vec3 vN; varying vec3 vP;
        void main() {
          vec3 n = normalize(vN);
          vec3 east = normalize(vec3(n.z, 0.0, -n.x) + vec3(1e-6, 0.0, 0.0));
          vec3 north = cross(n, east);
          vec2 px = vec2(1.0 / 2048.0, 1.0 / 1024.0);
          float dx = texture2D(uTopo, vUv + vec2(px.x, 0.0)).r - texture2D(uTopo, vUv - vec2(px.x, 0.0)).r;
          float dy = texture2D(uTopo, vUv + vec2(0.0, px.y)).r - texture2D(uTopo, vUv - vec2(0.0, px.y)).r;
          vec3 bn = normalize(n - 1.6 * (dx * east + dy * north));

          float sunEl = dot(n, uSun);                       // sin(Güneş yükselimi)
          float day = smoothstep(-0.105, 0.09, sunEl);      // -6 derece: sivil alacakaranlık
          float light = 0.12 + 1.05 * max(dot(bn, uSun), 0.0);
          vec3 view = normalize(cameraPosition - vP);
          float water = texture2D(uWater, vUv).r;
          float spec = pow(max(dot(reflect(-uSun, n), view), 0.0), 40.0) * water * 0.35;
          vec3 dayCol = texture2D(uDay, vUv).rgb * light * 1.25 + spec;
          vec3 nt = texture2D(uNight, vUv).rgb;
          vec3 nightCol = nt * vec3(0.30, 0.30, 0.42) + vec3(1.0, 0.78, 0.48) * smoothstep(0.06, 0.7, nt.r) + texture2D(uDay, vUv).rgb * 0.012;
          vec3 col = mix(nightCol, dayCol, day);
          float rim = pow(1.0 - max(dot(n, view), 0.0), 3.5);
          col += vec3(0.16, 0.38, 0.85) * rim * (0.08 + 0.75 * day);

          if (uFoot > 0.5) {
            // Uydunun bu noktadaki yükselimi eşiğin üstündeyse footprint içindedir.
            float s = dot(n, normalize(uSat - vP));
            float w = max(fwidth(s), 1e-5);
            col = mix(col, uFootColor, 0.13 * smoothstep(-w, w, s - uSinMinEl));
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );

  const air = new THREE.Mesh(
    new THREE.SphereGeometry(6.52, 96, 48),
    new THREE.ShaderMaterial({
      uniforms: { uSun: uniforms.uSun },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec3 vP;
        void main() { vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun; varying vec3 vP;
        void main() {
          vec3 ray = normalize(vP - cameraPosition);
          float h = length(cross(cameraPosition, ray));      // ışının yer merkezine en yakın uzaklığı
          float a = pow(clamp((6.52 - h) / (6.52 - 6.36), 0.0, 1.0), 2.2);
          float lit = smoothstep(-0.25, 0.35, dot(normalize(vP), uSun));
          gl_FragColor = vec4(vec3(0.25, 0.5, 1.0) * a * (0.05 + 0.75 * lit), 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );

  const swap = async (slot: 'uDay' | 'uNight' | 'uTopo' | 'uWater', name: string) => {
    try {
      const t = await load(name, slot === 'uDay' || slot === 'uNight');
      uniforms[slot].value.dispose();
      uniforms[slot].value = t;
    } catch {
      // Görsel inmezse Dünya önceki, daha kaba haliyle kalır
    }
  };
  // Önce 50 KB'lik kaba görseller; ayrıntılılar uydu verisinden sonra `detail()` ile iner
  const first = Promise.all([swap('uDay', 'earth-day-small'), swap('uNight', 'earth-night-small')]);
  const detail = async () => {
    await first;
    await Promise.all([swap('uDay', 'earth-day'), swap('uNight', 'earth-night'), swap('uTopo', 'earth-topology'), swap('uWater', 'earth-water')]);
  };
  return { earth, air, uniforms, detail };
}

/** Süs amaçlı yıldızlar; gerçek bir yıldız kataloğu değildir. */
export function createStars(): THREE.Points {
  const n = 2600;
  const p = new Float32Array(n * 3);
  const c = new Float32Array(n * 3);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < n; i++) {
    const z = rnd() * 2 - 1;
    const a = rnd() * 2 * Math.PI;
    const r = Math.sqrt(1 - z * z) * 900;
    p.set([r * Math.cos(a), z * 900, r * Math.sin(a)], i * 3);
    const b = 0.15 + 0.7 * rnd() ** 4;
    c.set([b, b, b * 1.08], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, depthWrite: false }));
}
