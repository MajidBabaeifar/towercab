// Preloaded with --import: writes the name of every file a command loads to $LOADS (AGT-15).
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('node:')) appendFileSync(process.env.LOADS, `${url}\n`);
    return next(url, context);
  },
});
