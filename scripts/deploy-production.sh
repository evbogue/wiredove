#!/usr/bin/env bash
# Run as root on the production host with a verified, published commit.
set -euo pipefail
umask 022

commit=${1:-}
if [[ $# != 1 || ! $commit =~ ^[0-9a-f]{40}$ ]]; then
  echo "Usage: $0 <published 40-character commit>" >&2
  exit 2
fi

repo=KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo
git_url="https://anproto.com/git/$repo.git"
releases=/opt/anproto-app-releases
current=/opt/anproto-app-current
release="$releases/$commit"
units=(anproto-app-anproto.service anproto-app-wiredove.service anproto-app-evbogue.service)
domains=(anproto.com wiredove.net evbogue.com)
titles=(Anproto Wiredove Ev)
entry_routes=(/ / /app)

exec 9>/run/lock/anproto-app-release.lock
flock -n 9
test -L "$current"
previous=$(readlink -e "$current")
[[ $previous == "$releases/"* ]]
for unit in "${units[@]}"; do
  test "$(systemctl show "$unit" -p WorkingDirectory --value)" = "$current"
  systemctl is-active --quiet "$unit"
done

backup=$(mktemp -d "/root/deploy-backups/anproto-app-${commit:0:7}.XXXXXX")
printf '%s\n' "$previous" > "$backup/previous-release"
echo "Rollback backup $backup"
for i in "${!units[@]}"; do
  systemctl cat "${units[$i]}" > "$backup/${units[$i]}"
  curl -fsS --max-time 15 "https://${domains[$i]}/vapid-public-key" -o "$backup/${domains[$i]}.vapid"
done

switched=0
restarted=()
stage=
point_release() {
  local link="$current.${backup##*.}"
  ln -s "$1" "$link"
  mv -Tf "$link" "$current"
}
finish() {
  local status=$?
  if (( status != 0 && switched )); then
    echo "Rollout failed. Restoring $previous." >&2
    point_release "$previous"
    for unit in "${restarted[@]}"; do
      systemctl restart "$unit"
      systemctl is-active "$unit"
    done
  fi
  if [[ -n $stage ]]; then rm -rf -- "$stage"; fi
}
trap finish EXIT

test "$(git ls-remote --exit-code "$git_url" refs/heads/master | cut -f1)" = "$commit"
if [[ ! -d $release ]]; then
  stage=$(mktemp -d "$releases/.build-${commit:0:7}.XXXXXX")
  git clone --single-branch --branch master "$git_url" "$stage/source"
  git -C "$stage/source" checkout --detach "$commit"
  git -C "$stage/source" fsck --full
  (
    cd "$stage/source"
    nice -n 10 npm --prefix legacy-wiredove ci --omit=dev --no-audit --no-fund
    nice -n 10 npm --prefix anproto-app ci --no-audit --no-fund
    ANPROTO_GIT_REPO="$repo" WIREDOVE_PREVIEW_FEED_BACKEND= VITE_WIREDOVE_HOSTED=0 \
      nice -n 10 npm --prefix anproto-app run build
    node --check serve-app-node.js
    test -s anproto-app/dist/index.html
  )
  mv -T "$stage/source" "$release"
fi

test "$(git -C "$release" rev-parse HEAD)" = "$commit"
test "$(git ls-remote --exit-code "$git_url" refs/heads/master | cut -f1)" = "$commit"
dist="$release/anproto-app/dist"
entry=$(sed -n 's/.*src="\(\/assets\/index-[^"]*\.js\)".*/\1/p' "$dist/index.html")
test -n "$entry"
if [[ $previous != "$release" ]]; then
  point_release "$release"
  switched=1
fi

for i in "${!units[@]}"; do
  unit=${units[$i]}
  domain=${domains[$i]}
  origin="https://$domain"
  if (( switched )); then
    restarted+=("$unit")
    systemctl restart "$unit"
  fi
  curl -fsS --retry 5 --retry-all-errors --retry-delay 1 --max-time 8 \
    "$origin${entry_routes[$i]}" -o "$backup/$domain.html"
  systemctl is-active --quiet "$unit"
  pid=$(systemctl show "$unit" -p MainPID --value)
  test "$(readlink -e "/proc/$pid/cwd")" = "$release"
  grep -Fq "<title>${titles[$i]}</title>" "$backup/$domain.html"
  grep -Fq "src=\"$entry\"" "$backup/$domain.html"
  for asset in "$dist$entry" "$dist"/assets/App-*.js; do
    curl -fsS --max-time 15 "$origin/assets/${asset##*/}" -o "$backup/asset"
    cmp "$asset" "$backup/asset"
  done
  curl -fsS --retry 4 --retry-all-errors --retry-delay 2 --max-time 15 \
    "$origin/api/application" -o /dev/null
  curl -fsS --max-time 15 "$origin/api/git/$repo/commit?rev=$commit" |
    node -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8")); if(d.details?.hash!==process.argv[1]) process.exit(1)' "$commit"
  curl -fsS --max-time 10 "$origin/vapid-public-key" -o "$backup/$domain.vapid.after"
  cmp "$backup/$domain.vapid" "$backup/$domain.vapid.after"
  if [[ $domain == evbogue.com ]]; then
    curl -fsS --retry 4 --retry-all-errors --retry-delay 2 --max-time 20 "$origin/" -o /dev/null
    curl -fsS --max-time 15 "$origin/timeline/" -o /dev/null
  fi
  echo "Verified $domain at $commit"
done
