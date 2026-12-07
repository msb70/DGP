-- 2026-12-07 · Modo prueba de WhatsApp. Mientras whatsapp_prueba.activo = true, la función whatsapp envía TODOS los avisos
-- (clientes, conductores, torre) al teléfono de prueba y anota el destinatario original en notificaciones.motivo.
-- Apagar al terminar las pruebas: update reglas set valor = jsonb_set(valor, '{activo}', 'false') where clave = 'whatsapp_prueba';
insert into reglas (clave, valor, descripcion, accion)
values ('whatsapp_prueba', '{"activo": true, "telefono": "50761550361"}',
        'MODO PRUEBA de WhatsApp: si activo = true, todos los avisos se envían a «telefono» en vez de al cliente o al usuario real. Apagar antes de operar en real.',
        'notificaciones')
on conflict (clave) do update set valor = excluded.valor, descripcion = excluded.descripcion;
