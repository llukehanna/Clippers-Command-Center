import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: { bindings: { LIVE_HUB_SECRET: 'test-secret', LIVE_ARM_SECRET: 'arm-secret' } },
    }),
  ],
});
