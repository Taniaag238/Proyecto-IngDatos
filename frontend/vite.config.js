import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// http-proxy conserva Origin y Sec-Fetch-Site. La API decide si admite la escritura.
const proxy = { '/api': { target: 'http://127.0.0.1:3000' } };

export default defineConfig({
    base: './',
    plugins: [react()],
    server: {
        host: '127.0.0.1', port: 5173, strictPort: true,
        cors: false, proxy
    },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, cors: false, proxy }
});
