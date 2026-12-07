-- 2026-12-07 · Modo prueba de WhatsApp. Mientras whatsapp_prueba.activo = true, la función whatsapp envía TODOS los avisos
-- (clientes, conductores, torre) al teléfono de prueba y anota el destinatario original en notificaciones.motivo.
-- La migración la crea APAGADA (una instalación nueva nunca desvía avisos). Para encenderla en pruebas:
--   update reglas set valor = '{"activo": true, "telefono": "507XXXXXXXX"}' where clave = 'whatsapp_prueba';
-- (En DGP se encendió a mano el 7-dic-2026 con el teléfono de Miguel para las pruebas de ruta.)
insert into reglas (clave, valor, descripcion, accion)
values ('whatsapp_prueba', '{"activo": false, "telefono": ""}',
        'MODO PRUEBA de WhatsApp: si activo = true, todos los avisos se envían a «telefono» en vez de al cliente o al usuario real. Apagar antes de operar en real.',
        'notificaciones')
on conflict (clave) do nothing;
