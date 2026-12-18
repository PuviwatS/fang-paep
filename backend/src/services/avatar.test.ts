import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeAvatar } from "./avatar";

describe("profile avatar uploads", () => {
  it("normalizes a genuine JPEG into a small square image", async () => {
    const jpeg = await sharp({ create: { width: 80, height: 160, channels: 3, background: "#ab4567" } })
      .jpeg()
      .toBuffer();
    const normalized = await normalizeAvatar(`data:image/jpeg;base64,${jpeg.toString("base64")}`);
    const metadata = await sharp(normalized).metadata();
    expect(metadata).toMatchObject({ format: "jpeg", width: 128, height: 128 });
    expect(metadata.exif).toBeUndefined();
  });

  it("rejects spoofed or oversized images", async () => {
    await expect(normalizeAvatar("data:image/jpeg;base64,PHN2Zy8+ ")).rejects.toMatchObject({ status: 400 });
    await expect(
      normalizeAvatar(`data:image/jpeg;base64,${Buffer.alloc(25_000).toString("base64")}`),
    ).rejects.toMatchObject({ status: 400 });
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } })
      .png()
      .toBuffer();
    await expect(normalizeAvatar(`data:image/jpeg;base64,${png.toString("base64")}`)).rejects.toMatchObject({
      status: 400,
    });
  });
});
