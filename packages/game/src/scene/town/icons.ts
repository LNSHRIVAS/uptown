// The little icons over citizens' heads, drawn once on a canvas: a heart
// and a check as they leave happy, a storm cloud as they give up, and a
// "loading" bubble while they wait; and the bakery's sign (a loaf on a
// cream board) and the soft red glow round the data center's beacon.
// Code-built in the town's palette, so they need no image files.
import { CanvasTexture, SRGBColorSpace } from "three";
import { palette } from "./townTheme";

export type IconKind =
  "heart" | "check" | "cloud" | "bubble" | "bread" | "glow";

const SIZE = 128;

function draw(kind: IconKind, ctx: CanvasRenderingContext2D) {
  const s = SIZE;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (kind === "heart") {
    ctx.fillStyle = palette.white;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = palette.terracotta;
    ctx.beginPath();
    const x = s / 2;
    const y = s * 0.36;
    ctx.moveTo(x, s * 0.78);
    ctx.bezierCurveTo(s * 0.12, s * 0.5, s * 0.22, s * 0.16, x, y);
    ctx.bezierCurveTo(s * 0.78, s * 0.16, s * 0.88, s * 0.5, x, s * 0.78);
    ctx.fill();
  } else if (kind === "check") {
    ctx.fillStyle = palette.white;
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.sageDeep;
    ctx.lineWidth = s * 0.13;
    ctx.beginPath();
    ctx.moveTo(s * 0.28, s * 0.52);
    ctx.lineTo(s * 0.44, s * 0.68);
    ctx.lineTo(s * 0.74, s * 0.34);
    ctx.stroke();
  } else if (kind === "cloud") {
    ctx.fillStyle = "#7d8792";
    for (const [cx, cy, r] of [
      [0.32, 0.46, 0.2],
      [0.52, 0.36, 0.24],
      [0.7, 0.48, 0.18],
      [0.5, 0.52, 0.2],
    ] as const) {
      ctx.beginPath();
      ctx.arc(s * cx, s * cy, s * r, 0, Math.PI * 2);
      ctx.fill();
    }
    // A small yellow bolt (red stays for the data center's problems).
    ctx.fillStyle = "#f2c94c";
    ctx.beginPath();
    ctx.moveTo(s * 0.52, s * 0.6);
    ctx.lineTo(s * 0.4, s * 0.82);
    ctx.lineTo(s * 0.5, s * 0.8);
    ctx.lineTo(s * 0.44, s * 0.98);
    ctx.lineTo(s * 0.62, s * 0.72);
    ctx.lineTo(s * 0.52, s * 0.74);
    ctx.lineTo(s * 0.58, s * 0.6);
    ctx.fill();
  } else if (kind === "bread") {
    // A loaf on a cream board with a wooden edge.
    ctx.fillStyle = palette.wood;
    ctx.beginPath();
    ctx.roundRect(s * 0.02, s * 0.02, s * 0.96, s * 0.96, s * 0.16);
    ctx.fill();
    ctx.fillStyle = palette.white;
    ctx.beginPath();
    ctx.roundRect(s * 0.09, s * 0.09, s * 0.82, s * 0.82, s * 0.12);
    ctx.fill();
    ctx.fillStyle = "#d9a35b";
    ctx.strokeStyle = "#b4783a";
    ctx.lineWidth = s * 0.035;
    ctx.beginPath();
    ctx.ellipse(s / 2, s * 0.54, s * 0.32, s * 0.2, -0.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // The scores across the top of the loaf.
    ctx.beginPath();
    for (const dx of [-0.15, 0, 0.15]) {
      ctx.moveTo(s * (0.5 + dx - 0.05), s * 0.47);
      ctx.lineTo(s * (0.5 + dx + 0.06), s * 0.6);
    }
    ctx.stroke();
  } else if (kind === "glow") {
    // A soft red halo, brightest in the middle.
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(255, 96, 72, 1)");
    g.addColorStop(0.3, "rgba(229, 65, 47, 0.6)");
    g.addColorStop(0.6, "rgba(229, 65, 47, 0.2)");
    g.addColorStop(1, "rgba(229, 65, 47, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  } else {
    // A speech bubble with three dots.
    ctx.fillStyle = palette.white;
    ctx.strokeStyle = "#cdbf9f";
    ctx.lineWidth = s * 0.04;
    ctx.beginPath();
    ctx.roundRect(s * 0.08, s * 0.18, s * 0.84, s * 0.52, s * 0.22);
    ctx.moveTo(s * 0.36, s * 0.68);
    ctx.lineTo(s * 0.3, s * 0.88);
    ctx.lineTo(s * 0.52, s * 0.69);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = palette.slate;
    for (const cx of [0.32, 0.5, 0.68]) {
      ctx.beginPath();
      ctx.arc(s * cx, s * 0.44, s * 0.065, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

const cache = new Map<IconKind, CanvasTexture>();

/** The icon's texture, drawn on first use. */
export function iconTexture(kind: IconKind): CanvasTexture {
  let tex = cache.get(kind);
  if (tex === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    draw(kind, canvas.getContext("2d")!);
    tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 4;
    cache.set(kind, tex);
  }
  return tex;
}
