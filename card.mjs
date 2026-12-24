import sharp from "sharp";

export async function renderCard({ name, category, photo }) {
  return sharp(photo).resize(1200, 630, { position: "top" }).jpeg().toBuffer();
}
