// Crea el admin de prueba LOCAL (idempotente): node supabase/tests/crear-admin.mjs
import { asegurarAdmin, ADMIN_EMAIL, ADMIN_PASS, config } from './lib.mjs';
await asegurarAdmin();
console.log(`Admin local listo.\n  URL: ${config().url}\n  email: ${ADMIN_EMAIL}\n  contraseña: ${ADMIN_PASS}`);
