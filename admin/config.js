// Configuración PÚBLICA (no son secretos: RLS y las RPC protegen los datos). Nunca pongas aquí la service_role.
// Si cambias supabaseUrl, actualiza también connect-src en la CSP de index.html (https y wss del proyecto).
// Para probar con Supabase local: supabaseUrl 'http://127.0.0.1:54321' y la clave anon de 'supabase status'.
window.KB_CONFIG = {
  supabaseUrl: 'https://uepydhzndrtbsrogiwuj.supabase.co',
  supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVlcHlkaHpuZHJ0YnNyb2dpd3VqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0NDY5ODUsImV4cCI6MjExMzAyMjk4NX0.eCkoBF255ypiO-aoqL__C7Ykm9tvdnOD_EVK_Sg2zes',
};
