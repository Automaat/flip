import { NextResponse } from "next/server";
import { z } from "zod";
import { lessonKey } from "@/lib/lesson";
import { lessonQueue } from "@/lib/review-queue";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const slot = z.enum(["1", "2", "3"]).safeParse(new URL(req.url).searchParams.get("slot"));
  if (!slot.success) return NextResponse.json({ error: "invalid slot" }, { status: 400 });
  const now = new Date();
  const key = lessonKey(now, Number(slot.data));
  const lesson = await lessonQueue(key, now);
  return NextResponse.json({ key, remaining: lesson?.remaining ?? 0 });
}
