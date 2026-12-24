import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// GitHub Pages project site base path after the repository rename.
const base = process.env.GITHUB_ACTIONS ? '/RUVANTIR-SALES-AI/' : '/';

const env = ((globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {});
const allowedHosts: string[] = [
  ...(env.VITE_ALLOWED_HOST ? [env.VITE_ALLOWED_HOST] : []),
  ...(env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS
    ? env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS.split(',').map((h: string) => h.trim()).filter(Boolean)
    : []),
];

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3004,
    allowedHosts: allowedHosts.length > 0 ? allowedHosts : undefined,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
