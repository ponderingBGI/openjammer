import { fileURLToPath } from 'node:url';
import codspeedPlugin from '@codspeed/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [codspeedPlugin()],
    resolve: {
        alias: {
            '@openjammer/oj-ui': fileURLToPath(new URL('./packages/oj-ui/src/index.ts', import.meta.url)),
        },
    },
    test: {
        environment: 'node',
        fileParallelism: false,
        testTimeout: 120_000,
        benchmark: {
            include: ['src/**/*.bench.ts'],
        },
    },
});
