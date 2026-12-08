// DGP · OAuth de Zoho compartido (A2, 8-dic-2026). Antes había 3 copias distintas (zoho, consulta, zoho-diag) que enviaban el
// refresh_token y el client_secret en la URL (quedan en logs de proxies y del propio Zoho). Ahora van en el CUERPO del POST
// (application/x-www-form-urlencoded), como indica OAuth 2.0 (RFC 6749 §2.3.1 / §6).
export function sinSecretosEnUrl(url: string): boolean {
  return !/[?&](refresh_token|client_secret|code|access_token)=/i.test(url);
}
export async function oauthToken(accountsBase: string, params: Record<string, string>): Promise<{ r: Response; j: any }> {
  const url = `${accountsBase}/oauth/v2/token`;
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() });
  const j = await r.json().catch(() => ({}));
  return { r, j };
}
