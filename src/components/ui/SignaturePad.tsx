"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

export interface SignaturePadHandle {
  clear: () => void;
  isEmpty: () => boolean;
  /** The drawing cropped to the ink, as a transparent PNG; null when nothing was drawn. */
  toFile: (name?: string) => Promise<File | null>;
}

/** Ink is always dark: the signature is printed on white paper whatever the screen theme. */
const INK = "#0f172a";

/** Draw a signature with the mouse, a pen or a finger. */
const SignaturePad = forwardRef<SignaturePadHandle, { height?: number; onChange?: (empty: boolean) => void }>(function SignaturePad({ height = 180, onChange }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [empty, setEmpty] = useState(true);

  // Size the bitmap to the element (and the screen's pixel density) so lines stay sharp.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    const rect = c.getBoundingClientRect();
    c.width = Math.round(rect.width * ratio);
    c.height = Math.round(height * ratio);
    const g = c.getContext("2d");
    if (g) {
      g.scale(ratio, ratio);
      g.lineCap = "round";
      g.lineJoin = "round";
      g.lineWidth = 2.4;
      g.strokeStyle = INK;
    }
  }, [height]);

  const mark = (isEmpty: boolean) => {
    setEmpty(isEmpty);
    onChange?.(isEmpty);
  };

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  useImperativeHandle(ref, () => ({
    clear() {
      const c = canvasRef.current;
      c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
      mark(true);
    },
    isEmpty: () => empty,
    async toFile(name = "signature.png") {
      const c = canvasRef.current;
      if (!c || empty) return null;
      const g = c.getContext("2d");
      if (!g) return null;
      // Crop to the ink with a small margin.
      const { data, width, height: h } = g.getImageData(0, 0, c.width, c.height);
      let minX = width, minY = h, maxX = -1, maxY = -1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < width; x++) {
          if (data[(y * width + x) * 4 + 3] > 0) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < 0) return null;
      const pad = 8;
      minX = Math.max(0, minX - pad);
      minY = Math.max(0, minY - pad);
      maxX = Math.min(width - 1, maxX + pad);
      maxY = Math.min(h - 1, maxY + pad);
      const out = document.createElement("canvas");
      out.width = maxX - minX + 1;
      out.height = maxY - minY + 1;
      out.getContext("2d")?.drawImage(c, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
      return new Promise((resolve) => out.toBlob((b) => resolve(b ? new File([b], name, { type: "image/png" }) : null), "image/png"));
    },
  }));

  return (
    <canvas
      ref={canvasRef}
      className="sigPad"
      style={{ height }}
      aria-label="Signature pad: draw your signature"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drawing.current = true;
        last.current = point(e);
        const g = e.currentTarget.getContext("2d");
        if (g && last.current) {
          // A dot for a single tap.
          g.beginPath();
          g.arc(last.current.x, last.current.y, 1.2, 0, Math.PI * 2);
          g.fillStyle = INK;
          g.fill();
        }
        if (empty) mark(false);
      }}
      onPointerMove={(e) => {
        if (!drawing.current || !last.current) return;
        const p = point(e);
        const g = e.currentTarget.getContext("2d");
        if (!g) return;
        g.beginPath();
        g.moveTo(last.current.x, last.current.y);
        g.lineTo(p.x, p.y);
        g.stroke();
        last.current = p;
      }}
      onPointerUp={() => {
        drawing.current = false;
        last.current = null;
      }}
      onPointerCancel={() => {
        drawing.current = false;
        last.current = null;
      }}
    />
  );
});

export default SignaturePad;
