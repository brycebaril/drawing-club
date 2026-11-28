import { NextResponse } from "next/server";
import { jsonError, parseModifiedSince, parseSessionWindow, requireModelBookingKey } from "@/lib/models/api";
import { getSessionFeed } from "@/lib/models/sessionFeed";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireModelBookingKey(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsedWindow = parseSessionWindow(params);
  if (!parsedWindow.ok) return jsonError(400, parsedWindow.error);
  const modifiedSince = parseModifiedSince(params.get("modified-on-or-after"));
  if (!modifiedSince.ok) return jsonError(400, modifiedSince.error);

  return NextResponse.json(await getSessionFeed(parsedWindow.window, modifiedSince.value ?? undefined));
}
