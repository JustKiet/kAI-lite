import { VStack } from '@astryxdesign/core/Stack';
import type { CSSProperties } from 'react';
import { cobalt } from './cobalt';
import { reducedMotion } from './motion';
import still from './silk.webp';

/** The silk's colours as shader calls: `#2370ff` becomes `hex(35., 112., 255.)`. */
const stop = Object.fromEntries(Object.entries(cobalt.silk).map(([name, color]) => [
  name, `hex(${color.match(/\w\w/g)!.map((pair) => `${parseInt(pair, 16)}.`).join(', ')})`,
])) as Record<keyof typeof cobalt.silk, string>;

/** Cobalt silk, lit from the upper left. At `time` 0 it is exactly the still in silk.webp, which shows until it runs. */
const fragment = `
precision highp float;
uniform vec2 size;
uniform float time;
uniform vec2 light;

vec3 hex(float r, float g, float b) { return pow(vec3(r, g, b) / 255., vec3(2.2)); }

float noise(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

vec3 ramp(float t) {
  vec3 c = mix(${stop.night}, ${stop.dusk}, smoothstep(0., .3, t));
  c = mix(c, ${stop.deep}, smoothstep(.22, .52, t));
  c = mix(c, ${stop.brand}, smoothstep(.45, .76, t));
  c = mix(c, ${stop.light}, smoothstep(.74, .92, t));
  return mix(c, ${stop.pale}, smoothstep(.9, 1.05, t));
}

float cloth(vec2 p) {
  p = mat2(.86, -.5, .5, .86) * p;
  float wave = .34 * sin(p.x * 1.7 + .4 + time * .23) + .16 * sin(p.x * 3.1 + p.y * 1.2 - time * .31);
  float v = p.y + wave;
  return .20 * sin(v * 5.2 + .6 * sin(p.x * 1.3 + time * .19) - time * .27)
    + .09 * sin(v * 9.4 + p.x * 1.6 + 1. + time * .35) + .10 * sin(p.x * 1.6 - v - time * .15);
}

void main() {
  // Covers the box from its bottom left, like the still behind it.
  vec2 p = gl_FragCoord.xy / max(size.y, size.x * .640625);
  vec2 e = vec2(.002, 0.);
  vec3 normal = normalize(vec3(cloth(p - e.xy) - cloth(p + e.xy), cloth(p - e.yx) - cloth(p + e.yx), .0062));
  vec3 lamp = normalize(vec3(vec2(-.45, .7) + light, .6));
  float diffuse = .5 + .5 * dot(normal, lamp);
  float sheen = pow(max(dot(normal, normalize(lamp + vec3(0., 0., 1.))), 0.), 18.);
  vec3 c = ramp((.06 + .66 * diffuse * diffuse + .20 * sheen) * mix(.72, 1.05, smoothstep(0., .8, p.y)));
  // A trace of grain keeps the dark gradients from banding.
  gl_FragColor = vec4(pow(c, vec3(1. / 2.2)) + (noise(gl_FragCoord.xy) + noise(gl_FragCoord.xy + 71.) - 1.) / 255., 1.);
}`;

/** As slow as a lava lamp: a fold takes about half a minute to cross the panel. */
const speed = 0.22;

/** The silk is one long blur, so a third of the pixels looks the same and costs a ninth of the work. */
const scale = 1 / 3;

function run(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  const gl = canvas.getContext('webgl', { antialias: false });
  const program = gl?.createProgram();
  if (!gl || !program) return;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }'], [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const [size, time, light] = [uniform('size'), uniform('time'), uniform('light')];

  const pointer = { x: 0, y: 0 };
  const lamp = { x: 0, y: 0 };
  const follow = (event: PointerEvent) => {
    pointer.x = event.clientX / window.innerWidth - 0.5;
    pointer.y = 0.5 - event.clientY / window.innerHeight;
  };
  let frame = 0;
  let last = 0;
  let elapsed = 0;
  const draw = (now: number) => {
    // A hidden window stops the frames. Carry on from where the silk was, not from where it would have been.
    const step = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    elapsed += step * speed;
    const ease = 1 - Math.exp(-step * 0.8);
    lamp.x += (pointer.x * 0.4 - lamp.x) * ease;
    lamp.y += (pointer.y * 0.3 - lamp.y) * ease;
    const width = Math.max(1, Math.round(canvas.clientWidth * scale));
    const height = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.uniform2f(size, width, height);
    gl.uniform1f(time, elapsed);
    gl.uniform2f(light, lamp.x, lamp.y);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    frame = requestAnimationFrame(draw);
  };
  const stop = () => {
    cancelAnimationFrame(frame);
    canvas.style.visibility = 'hidden'; // Back to the still
  };
  window.addEventListener('pointermove', follow);
  canvas.addEventListener('webglcontextlost', stop);
  frame = requestAnimationFrame(draw);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', follow);
    canvas.removeEventListener('webglcontextlost', stop);
  };
}

const fill: CSSProperties = { position: 'absolute', inset: 0 };
const stillStyle: CSSProperties = { ...fill, background: `url(${still}) left bottom / cover no-repeat` };
const canvasStyle: CSSProperties = { ...fill, width: '100%', height: '100%' };

/**
 * Slowly flowing silk that fills its container, which needs `position: relative` and puts its content after it. The
 * light leans towards the pointer. A still shows until it runs, without WebGL, and for reduced motion.
 */
export function Silk() {
  return (
    <VStack aria-hidden="true" style={stillStyle}>
      {!reducedMotion() && <canvas ref={run} style={canvasStyle} />}
    </VStack>
  );
}
