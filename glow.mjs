import sharp from "sharp";

// 画面の仕上げまで使う仮の背景。
export async function renderGlow(photo) {
  return sharp(photo).resize(48, 80).blur(9).modulate({ brightness: 1.4, saturation: 0.5 }).webp({ quality: 45 }).toBuffer();
}
