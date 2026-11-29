// One node of the data center: its instances as units of its component's
// silhouette, a floating label, a "×N" badge past the cap and an "off"
// sign while it is down. Draws what the frame says; decides nothing.
import { Html, RoundedBox } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useLayoutEffect, useMemo, type CSSProperties } from "react";
import { Color, MeshStandardMaterial } from "three";
import { useUi } from "../store";
import { instanceUnits, type PlacedNode } from "./layout";
import { kindStyle, theme, type KindStyle } from "./theme";

export function NodeBlock({ node }: { readonly node: PlacedNode }) {
  const instances = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.instances ?? 1,
  );
  const offline = useUi(
    (s) => s.frame?.nodes.find((n) => n.id === node.id)?.offline ?? false,
  );
  const style = kindStyle(node.kind);
  const units = instanceUnits(node.kind, instances);
  const { body, accent } = useFadingMaterials(style, offline, units.ghost);

  return (
    <group position={[node.x, 0, node.z]}>
      {units.offsets.map((o, i) => (
        <group key={i} position={[o.x, o.y, o.z]}>
          <Unit style={style} size={units.size} body={body} accent={accent} />
        </group>
      ))}
      <Html
        position={[0, units.top + theme.label.lift, 0]}
        center
        zIndexRange={[20, 0]}
        style={{ pointerEvents: "none" }}
      >
        <div style={labelRow}>
          <span style={label}>{node.id}</span>
          {units.badge !== null && (
            <span style={badge} aria-label={`${units.badge} instances`}>
              ×{units.badge}
            </span>
          )}
          {offline && <span style={offSign}>off</span>}
        </div>
      </Html>
    </group>
  );
}

/**
 * The node's two materials, easing to grey while it is down and back to its
 * colours when it comes up, over the theme's downFadeMs.
 */
function useFadingMaterials(
  style: KindStyle,
  offline: boolean,
  ghost: boolean,
) {
  const materials = useMemo(
    () => ({
      body: new MeshStandardMaterial({ color: style.color, roughness: 0.7 }),
      accent: new MeshStandardMaterial({ color: style.accent, roughness: 0.5 }),
    }),
    [style],
  );
  const target = useMemo(
    () => ({
      body: new Color(offline ? theme.colors.down : style.color),
      accent: new Color(offline ? theme.colors.downAccent : style.accent),
    }),
    [offline, style],
  );
  useLayoutEffect(() => {
    for (const m of [materials.body, materials.accent]) {
      m.transparent = ghost;
      m.opacity = ghost ? theme.ghostOpacity : 1;
      m.depthWrite = !ghost;
      m.needsUpdate = true;
    }
  }, [materials, ghost]);
  useFrame((_, dt) => {
    // 99% of the way in downFadeMs: e^(−4.6) ≈ 0.01.
    const k = 1 - Math.exp((-dt * 1000 * 4.6) / theme.timings.downFadeMs);
    materials.body.color.lerp(target.body, k);
    materials.accent.color.lerp(target.accent, k);
  });
  return materials;
}

interface UnitProps {
  readonly style: KindStyle;
  readonly size: readonly [number, number, number];
  readonly body: MeshStandardMaterial;
  readonly accent: MeshStandardMaterial;
}

/** One instance, centred on its own middle, in its kind's silhouette. */
function Unit({ style, size, body, accent }: UnitProps) {
  const [w, h, d] = size;
  const r = Math.min(theme.layout.cornerRadius, w / 4, h / 4, d / 4);
  switch (style.silhouette) {
    case "rack":
      return (
        <>
          <RoundedBox
            args={[w, h, d]}
            radius={r}
            material={body}
            castShadow
            receiveShadow
          />
          {[0.28, 0.08, -0.12].map((f) => (
            <mesh
              key={f}
              position={[w / 2 + 0.005, f * h, 0]}
              material={accent}
            >
              <boxGeometry args={[0.02, h * 0.07, d * 0.7]} />
            </mesh>
          ))}
        </>
      );
    case "router":
      return (
        <>
          <RoundedBox
            args={[w, h, d]}
            radius={r}
            material={body}
            castShadow
            receiveShadow
          />
          <mesh position={[0, h / 2 + 0.06, 0]} material={accent} castShadow>
            <cylinderGeometry args={[d * 0.28, d * 0.32, 0.12, 24]} />
          </mesh>
          {[-0.3, -0.1, 0.1, 0.3].map((f) => (
            <mesh
              key={f}
              position={[w / 2 + 0.005, 0, f * d]}
              material={accent}
            >
              <boxGeometry args={[0.02, h * 0.3, 0.06]} />
            </mesh>
          ))}
        </>
      );
    case "puck":
      return (
        <>
          <mesh material={body} castShadow receiveShadow>
            <cylinderGeometry args={[w / 2, w / 2, h, 6]} />
          </mesh>
          <mesh material={accent}>
            <cylinderGeometry args={[w / 2 + 0.02, w / 2 + 0.02, h * 0.2, 6]} />
          </mesh>
        </>
      );
    case "drum":
      return (
        <>
          <mesh material={body} castShadow receiveShadow>
            <cylinderGeometry args={[w / 2, w / 2, h, 32]} />
          </mesh>
          <mesh position={[0, h / 2 - h * 0.12, 0]} material={accent}>
            <cylinderGeometry
              args={[w / 2 + 0.015, w / 2 + 0.015, h * 0.1, 32]}
            />
          </mesh>
        </>
      );
    case "dome": {
      const plinth = h * 0.3;
      return (
        <>
          <RoundedBox
            args={[w, plinth, d]}
            radius={Math.min(r, plinth / 3)}
            position={[0, -h / 2 + plinth / 2, 0]}
            material={accent}
            castShadow
            receiveShadow
          />
          <mesh
            position={[0, -h / 2 + plinth, 0]}
            material={body}
            castShadow
            receiveShadow
          >
            <sphereGeometry
              args={[
                Math.min(w, d) * 0.45,
                32,
                16,
                0,
                Math.PI * 2,
                0,
                Math.PI / 2,
              ]}
            />
          </mesh>
        </>
      );
    }
    case "conveyor": {
      const belt = h * 0.55;
      return (
        <>
          <RoundedBox
            args={[w, belt, d]}
            radius={Math.min(r, belt / 3)}
            position={[0, -h / 2 + belt / 2, 0]}
            material={body}
            castShadow
            receiveShadow
          />
          {[-0.3, 0, 0.3].map((f) => (
            <mesh
              key={f}
              position={[f * w, -h / 2 + belt + (h - belt) / 2, 0]}
              material={accent}
              castShadow
            >
              <boxGeometry args={[w * 0.18, h - belt, d * 0.5]} />
            </mesh>
          ))}
        </>
      );
    }
  }
}

const labelRow: CSSProperties = {
  display: "flex",
  gap: 4,
  alignItems: "center",
  whiteSpace: "nowrap",
  fontFamily: "system-ui, sans-serif",
  fontSize: theme.label.fontPx,
  userSelect: "none",
};
const pill: CSSProperties = {
  padding: "1px 6px",
  borderRadius: 999,
  lineHeight: 1.4,
};
const label: CSSProperties = {
  ...pill,
  color: theme.colors.labelText,
  background: theme.colors.labelBackground,
  border: `1px solid ${theme.colors.labelBorder}`,
};
const badge: CSSProperties = {
  ...pill,
  color: theme.colors.badgeText,
  background: theme.colors.badgeBackground,
  fontWeight: 600,
};
const offSign: CSSProperties = {
  ...pill,
  color: theme.colors.offText,
  background: theme.colors.offBackground,
  fontWeight: 700,
  textTransform: "uppercase",
  fontSize: theme.label.fontPx - 2,
  letterSpacing: 0.5,
};
