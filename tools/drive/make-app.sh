#!/bin/bash
# make-app.sh <name>: runs in the QA machine; puts one made-up application into ~/trials/drive/<name> and installs its packages.
#
# Called by run.sh, which has copied apps/ beside this file. An application that is there gets the present files of apps/ alone; delete
# its folder to make it anew, with other packages for example. Besides the folders of apps/ there are variants of them:
#   wrapped                              several-pages whose files @sentry/nextjs wraps
#   several-pages-next15                 several-pages under Next 15
#   several-pages-built                  several-pages under Next 15 with a webpack build of its author's in .next
#   several-pages-compiler               several-pages with the React Compiler
#   several-pages-prefix                 several-pages whose scripts stand under an assetPrefix
#   guarded-edge14, -edge15, -node15     guarded with middleware.ts under Next 14 and 15, on the edge and the Node.js runtime
#   guarded-proxy16                      guarded with proxy.ts under Next 16
#   streamed-list-large                  streamed-list whose page has a built script of about 45 MB on webpack
#   <name>-turbopack                     any of them, with a dev script that starts Turbopack
set -euo pipefail
name=$1; [[ $name =~ ^[a-z0-9-]+$ ]] || { echo "no application $name"; exit 1; }
apps="$(cd "$(dirname "$0")" && pwd)/apps"; ready=~/trials/drive/$name
export PATH=~/tools/node/bin:$PATH NEXT_TELEMETRY_DISABLED=1
base=${name%-turbopack}
# `next dev` alone starts Turbopack from Next 16 on; older versions take the option.
on_turbopack() {
  [ "$base" = "$name" ] && return
  sed -i '' -e 's/next dev --webpack/next dev/' "$1/package.json"
  if grep -qE '"next": ?"\^?1[0-5]\.' "$1/package.json"; then sed -i '' 's/next dev"/next dev --turbopack"/' "$1/package.json"; fi
}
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
  several-pages-next15 | several-pages-built) cp -R "$apps/several-pages/" "$target/"
    npm --prefix "$target" pkg set dependencies.next=15.5.9 dependencies.typescript=5.9.3 scripts.dev='next dev' scripts.build='next build';;
  streamed-list-large) cp -R "$apps/streamed-list/" "$target/";;
  several-pages-compiler) cp -R "$apps/several-pages/" "$target/"
    printf 'export default { reactCompiler: true }\n' > "$target/next.config.mjs"
    npm --prefix "$target" pkg set dependencies.babel-plugin-react-compiler=1.0.0;;
  several-pages-prefix) cp -R "$apps/several-pages/" "$target/"
    printf "export default { assetPrefix: '/shop-static' }\n" > "$target/next.config.mjs";;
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
# Two tables of about 1.5 MB, so that the page's scripts and their maps take a while; no such file belongs into this repository.
if [[ $base == streamed-list* ]]; then
  mkdir -p lib; rows=30000; [ "$base" = streamed-list ] || rows=200000
  for table in prices sizes; do
    awk -v rows=$rows -v name="$(tr a-z A-Z <<< "$table")" 'BEGIN { printf "export const %s = [\n", name; for (row = 1; row <= rows; row++) printf "  \"%s number %d of a long table\",\n", tolower(name), row; print "]" }' > "lib/$table.ts"
  done
fi
# What the author's own build leaves in the folder, before Codebook ever runs the application.
[ "$base" != several-pages-built ] || npm run build 2>&1 | tail -1
git init -q .; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm "made for tools/drive"
mv "$target" "$ready"
