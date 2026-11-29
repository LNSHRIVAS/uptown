// The miniature look: a tilt-shift blur that keeps a band through the
// town's middle sharp and softens the top and bottom of the screen. Two
// separable blur passes on three's own EffectComposer (three/examples, no
// extra dependency), taking over the canvas's render loop while mounted.
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { Vector2 } from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { townTheme } from "./townTheme";

const TiltShiftShader = {
  uniforms: {
    tDiffuse: { value: null },
    direction: { value: new Vector2(1, 0) },
    resolution: { value: new Vector2(1, 1) },
    focus: { value: 0.5 },
    band: { value: 0.2 },
    maxBlur: { value: 2.5 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 direction;
    uniform vec2 resolution;
    uniform float focus;
    uniform float band;
    uniform float maxBlur;
    varying vec2 vUv;
    void main() {
      float away = max(0.0, abs(vUv.y - focus) - band);
      float amount = smoothstep(0.0, 0.5 - band, away) * maxBlur;
      vec2 stepUv = direction * amount / resolution;
      // A 9-tap Gaussian (sigma ~2 taps) along one axis.
      vec4 sum = texture2D(tDiffuse, vUv) * 0.2270270270;
      sum += texture2D(tDiffuse, vUv + stepUv * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv - stepUv * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv + stepUv * 3.2307692308) * 0.0702702703;
      sum += texture2D(tDiffuse, vUv - stepUv * 3.2307692308) * 0.0702702703;
      gl_FragColor = sum;
    }
  `,
};

function resize(
  composer: EffectComposer,
  size: { readonly width: number; readonly height: number },
  dpr: number,
) {
  composer.setPixelRatio(dpr);
  composer.setSize(size.width, size.height);
  for (const pass of composer.passes) {
    if (pass instanceof ShaderPass) {
      pass.uniforms["resolution"]!.value.set(
        size.width * dpr,
        size.height * dpr,
      );
      pass.uniforms["maxBlur"]!.value = townTheme.tiltShift.maxBlurPx * dpr;
    }
  }
}

export function TiltShift() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);

  const composer = useMemo(() => {
    const c = new EffectComposer(gl);
    c.addPass(new RenderPass(scene, camera));
    const t = townTheme.tiltShift;
    for (const dir of [new Vector2(1, 0), new Vector2(0, 1)]) {
      const pass = new ShaderPass(TiltShiftShader);
      pass.uniforms["direction"]!.value = dir;
      pass.uniforms["focus"]!.value = t.focus;
      pass.uniforms["band"]!.value = t.band;
      c.addPass(pass);
    }
    c.addPass(new OutputPass());
    return c;
  }, [gl, scene, camera]);

  useEffect(() => resize(composer, size, dpr), [composer, size, dpr]);

  useEffect(() => () => composer.dispose(), [composer]);

  // Priority 1: the composer renders the frame instead of the canvas.
  useFrame(() => composer.render(), 1);
  return null;
}
