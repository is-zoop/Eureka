const products = new Map([
  ["DEMO-001", { id: "DEMO-001", name: "模拟商品一", stock: 0 }],
  ["DEMO-002", { id: "DEMO-002", name: "模拟商品二", stock: 12 }],
]);

export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const product = params.getAll("itemId").length === 1 && products.get(params.get("itemId")!);
  const headers = { "Cache-Control": "no-store" };
  return product
    ? Response.json({ ok: true, product }, { headers })
    : Response.json({ ok: false, error: "未找到模拟商品" }, { status: 404, headers });
}
