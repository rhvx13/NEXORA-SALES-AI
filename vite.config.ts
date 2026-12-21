import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Typed access to process.env without adding Node types to the browser build.
type NodeEnv = Record<string, string | undefined>;
const env = ((globalThis as unknown as { process?: { env: NodeEnv } }).process?.env ?? {}) as NodeEnv;
const base = env.GITHUB_ACTIONS ? '/NEXORA-SALES-AI/' : '/';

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
