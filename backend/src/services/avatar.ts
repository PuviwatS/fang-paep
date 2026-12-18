import sharp from "sharp";
import { AppError } from "../middleware/error";

export const MAX_AVATAR_DATA_URL = 28_000;

export async function normalizeAvatar(dataUrl: string): Promise<Buffer> {
  const invalid = () => new AppError("invalid_avatar", "เลือกรูป JPG หรือ PNG แล้วลองอีกครั้ง", 400);
  if (dataUrl.length > MAX_AVATAR_DATA_URL || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl))
    throw invalid();

  try {
    const source = Buffer.from(dataUrl.slice("data:image/jpeg;base64,".length), "base64");
    const image = sharp(source, { limitInputPixels: 1024 * 1024 });
    if ((await image.metadata()).format !== "jpeg") throw invalid();
    const jpeg = await image.rotate().resize(128, 128, { fit: "cover" }).jpeg({ quality: 76 }).toBuffer();
    if (jpeg.length > 24_000) throw invalid();
    return jpeg;
  } catch {
    throw invalid();
  }
}
