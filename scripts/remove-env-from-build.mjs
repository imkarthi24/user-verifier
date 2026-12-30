// Runs at the end of "npm run build". Next.js copies .env files into the standalone output, which is what
// gets deployed, so a build on a developer machine would ship its vendor keys.
import { rmSync } from 'node:fs';

for (const name of ['.env', '.env.production']) rmSync(`.next/standalone/${name}`, { force: true });
