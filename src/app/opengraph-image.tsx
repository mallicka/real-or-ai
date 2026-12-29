import { ImageResponse } from "next/og";
import { GenericCard, OG_SIZE } from "@/components/og";

export const alt = "Real or AI — 10 faces. 5 real. 5 AI. Can you tell?";
export const size = OG_SIZE;
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(<GenericCard />, { ...OG_SIZE });
}
