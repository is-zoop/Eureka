import { NextResponse } from "next/server";
import { readModelsConfig, updateModelsConfigProvider, writeModelsConfig } from "@/server/models/models-config-store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(readModelsConfig());
}

export async function PUT(req: Request) {
  try {
    const body = await req.json() as Record<string, unknown>;
    writeModelsConfig(body);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const { name, nextName, provider } = await req.json() ?? {};
    if (typeof name !== "string" || !name.trim() || typeof nextName !== "string" || !nextName.trim()
      || (provider !== null && (typeof provider !== "object" || Array.isArray(provider)))) {
      return NextResponse.json({ error: "Invalid provider configuration" }, { status: 400 });
    }
    if (!updateModelsConfigProvider(name, nextName.trim(), provider)) {
      return NextResponse.json({ error: "Provider name already exists" }, { status: 409 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
