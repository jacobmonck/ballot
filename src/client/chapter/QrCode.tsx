import { encode } from "uqr";
import { type RefObject, useEffect, useRef } from "react";

const QR_PIXELS = 1024;

// Dark on white with a quiet edge, which every phone camera can read.
export function QrCode({
  url,
  label,
  className,
  canvasRef,
}: {
  url: string;
  label: string;
  className: string;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
}) {
  const own = useRef<HTMLCanvasElement>(null);
  const canvas = canvasRef ?? own;

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const { data, size } = encode(url, { ecc: "M", border: 4 });
    const cell = QR_PIXELS / size;
    context.fillStyle = "#fff";
    context.fillRect(0, 0, QR_PIXELS, QR_PIXELS);
    context.fillStyle = "#000";
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) context.fillRect(Math.floor(x * cell), Math.floor(y * cell), Math.ceil(cell), Math.ceil(cell));
      }),
    );
  }, [canvas, url]);

  return (
    <canvas ref={canvas} width={QR_PIXELS} height={QR_PIXELS} className={className} role="img" aria-label={label} />
  );
}
