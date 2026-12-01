import { defineConfig } from 'vite'

// An isolated test artifact; the application's entry point is unchanged.
export default defineConfig({
  build: {
    outDir: '.formatter-build',
    rolldownOptions: { input: 'formatter-spike.html' },
  },
})
