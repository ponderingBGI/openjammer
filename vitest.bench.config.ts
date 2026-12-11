import codspeedPlugin from '@codspeed/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    plugins: [codspeedPlugin()],
    test: {
        environment: 'node',
        benchmark: {
            include: ['src/**/*.bench.ts'],
            time: 500,
            warmupTime: 100,
        },
    },
});
