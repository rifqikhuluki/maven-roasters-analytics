export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(
    { status: "ok", service: "maven-roasters-analytics" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
