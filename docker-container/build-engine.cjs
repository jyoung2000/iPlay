const path = require('node:path');
require('esbuild').buildSync({
  entryPoints:[path.join(__dirname,'discovery-worker.ts')],
  bundle:true, platform:'node', target:'node22', format:'cjs',
  external:['./bridge.cjs'], outfile:path.join(__dirname,'engine.dist.cjs'),
});

require('esbuild').buildSync({
  entryPoints:[path.join(__dirname,'music-data.ts')],
  bundle:true, platform:'node', target:'node22', format:'cjs',
  outfile:path.join(__dirname,'music-data.dist.cjs'),
});
