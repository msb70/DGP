// DGP · Edge Function "zoho-diag": RETIRADA el 8-dic-2026 (revisión N3).
// Era un diagnóstico temporal de soporte que devolvía clientes, órdenes y paquetes de Zoho con solo el secreto del cron.
// Se deja esta versión vacía desplegada hasta borrarla desde el panel de Supabase (Edge Functions → zoho-diag → Delete).
Deno.serve(() => new Response(JSON.stringify({ error: "Función retirada" }), { status: 410, headers: { "content-type": "application/json" } }));
