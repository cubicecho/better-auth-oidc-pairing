import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    pool: 'threads',
    include: ['src/**/*.test.ts'],
    // graphql 16 ships a CommonJS and an ES build. Left to Node, graphql-better-auth would load the first
    // while the tests load the second, and graphql refuses a schema "from another realm".
    server: { deps: { inline: ['@cubicecho/graphql-better-auth'] } },
  },
});
