#!/bin/bash
# make-app.sh <name>: runs in the QA machine; puts one made-up application into ~/trials/drive/<name> and installs its packages.
#
# Called by run.sh, which has copied apps/ beside this file. An application that is there gets the present files of apps/ alone; delete
# its folder to make it anew, with other packages for example. Besides the folders of apps/ there are variants of them:
#   wrapped                              several-pages whose files @sentry/nextjs wraps
#   guarded-edge14, -edge15, -node15     guarded with middleware.ts under Next 14 and 15, on the edge and the Node.js runtime
#   guarded-proxy16                      guarded with proxy.ts under Next 16
#   <name>-turbopack                     any of them, with a dev script that starts Turbopack
set -euo pipefail
name=$1; [[ $name =~ ^[a-z0-9-]+$ ]] || { echo "no application $name"; exit 1; }
apps="$(cd "$(dirname "$0")" && pwd)/apps"; ready=~/trials/drive/$name
export PATH=~/tools/node/bin:$PATH NEXT_TELEMETRY_DISABLED=1
base=${name%-turbopack}
# `next dev` alone starts Turbopack from Next 16 on; older versions take the option.
on_turbopack() { [ "$base" = "$name" ] || sed -i '' -e 's/next dev --webpack/next dev/' -e "/\"next\":\"1[0-5]\./s/next dev\"/next dev --turbopack\"/" "$1/package.json"; }
if [ -d "$ready" ]; then
  if [ -d "$apps/$base" ]; then
    cp -R "$apps/$base/." "$ready/"; on_turbopack "$ready"; git -C "$ready" add -A
    git -C "$ready" diff --cached --quiet || git -C "$ready" -c user.name=qa -c user.email=qa@example.invalid commit -qm "changed in tools/drive"
  fi
  exit 0
fi
# Made beside its place: one that was cut off is made anew the next time.
target=$ready.making
rm -rf "$target"; mkdir -p "$target"
guard() { # next version, react version, file, name of the function, addition to its configuration
  cp -R "$apps/guarded/" "$target/"
  sed -e "s/function GUARD(/function $4(/" -e "s/^\(export const config = .*\) }$/\1$5 }/" "$target/guard.ts" > "$target/$3"; rm "$target/guard.ts"
  printf '{"name":"%s","private":true,"scripts":{"dev":"next dev"},"dependencies":{"next":"%s","react":"%s","react-dom":"%s"},"devDependencies":{"typescript":"5.9.3","@types/node":"24","@types/react":"19"}}\n' "$name" "$1" "$2" "$2" > "$target/package.json"
}
case $base in
  wrapped) cp -R "$apps/several-pages/" "$target/"
    cat > "$target/next.config.mjs" <<'X'
import { withSentryConfig } from '@sentry/nextjs/config'
export default withSentryConfig({}, { silent: true, telemetry: false, sourcemaps: { disable: true } })
X
    npm --prefix "$target" pkg set 'dependencies.@sentry/nextjs=^11.29.0';;
  guarded-edge14) guard 14.2.35 18.3.1 middleware.ts middleware "";;
  guarded-edge15) guard 15.5.9 19.2.3 middleware.ts middleware "";;
  guarded-node15) guard 15.5.9 19.2.3 middleware.ts middleware ", runtime: 'nodejs'";;
  guarded-proxy16) guard 16.5.3 19.3.1 proxy.ts proxy "";;
  *) [ -d "$apps/$base" ] || { echo "no application $name"; exit 1; }; cp -R "$apps/$base/" "$target/";;
esac
on_turbopack "$target"
cd "$target"; npm install --no-audit --no-fund 2>&1 | tail -1
# Next writes these files at the first start; a run would find a repository that changes under it.
if [ -d node_modules/next ]; then
  printf '{"compilerOptions":{"target":"ES2017","lib":["dom","dom.iterable","esnext"],"allowJs":true,"skipLibCheck":true,"strict":true,"noEmit":true,"incremental":true,"module":"esnext","esModuleInterop":true,"moduleResolution":"bundler","resolveJsonModule":true,"isolatedModules":true,"jsx":"react-jsx","plugins":[{"name":"next"}]},"include":["next-env.d.ts",".next/types/**/*.ts",".next/dev/types/**/*.ts","**/*.mts","**/*.ts","**/*.tsx"],"exclude":["node_modules"]}\n' > tsconfig.json
else
  printf '{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"bundler","strict":true,"lib":["ES2022","DOM"]},"include":["src"]}\n' > tsconfig.json
fi
printf 'node_modules\n.next\nnext-env.d.ts\n*.tsbuildinfo\n' >> .gitignore
git init -q .; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm "made for tools/drive"
mv "$target" "$ready"
