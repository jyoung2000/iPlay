#!/bin/sh
set -eu
umask 077
cd /mnt/user/appdata/jplay-install-127
test "$#" = 1
printf '%s  jplay-0.20.127.tar\n' "$1" | sha256sum -c -
docker load -i jplay-0.20.127.tar
data=/mnt/user/appdata/jplay/data
image=jplay:0.20.127
backup=jplay-before-127
if [ ! -e "$data" ]; then
  mkdir -p "$data"; chown 1000:1000 "$data"
fi
test -d "$data" && test ! -L "$data" && test "$(stat -c %u "$data")" = 1000 || exit 1
uplink=$(readlink -f /sys/class/net/bond0)
test -r "$uplink/statistics/rx_bytes" && test -r "$uplink/statistics/tx_bytes" && test -r "$uplink/speed" || { echo 'Missing bond0 counters.' >&2; exit 1; }
existing=no
unset JPLAY_ADMIN_PASSWORD
current=none
if docker container inspect jplay >/dev/null 2>&1; then
  current=$(docker inspect -f '{{.Config.Image}}' jplay)
  if [ "$current" = "$image" ]; then
    test "$(docker inspect -f '{{.Image}}' jplay)" = "$(docker image inspect -f '{{.Id}}' "$image")"
    docker start jplay
    exit 0
  fi
  case "$current" in
    jplay:0.20.11[6-9]|jplay:0.20.12[0-6]) ;;
    *) echo "Unexpected current image $current"; exit 1 ;;
  esac
  test "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}' jplay)" = "$data"
  if docker container inspect "$backup" >/dev/null 2>&1; then echo 'Backup already present.'; exit 1; fi
  # Forward an existing Unraid override by environment name only. Keep it
  # out of installer logs, command arguments and the persistent file.
  override=$(docker inspect -f '{{range .Config.Env}}{{if eq (index (split . "=") 0) "JPLAY_ADMIN_PASSWORD"}}{{println .}}{{end}}{{end}}' jplay)
  JPLAY_ADMIN_PASSWORD=${override#JPLAY_ADMIN_PASSWORD=}
  unset override
  existing=yes
fi
# Bootstrap by terminal only. No password travels in the script, argv or image.
secret="$data/.admin-password"
if [ ! -s "$secret" ] && [ -z "${JPLAY_ADMIN_PASSWORD:-}" ]; then
  test -t 0 || { echo 'Use an interactive terminal for initial administrator setup.' >&2; exit 1; }
  trap 'stty echo; exit 1' HUP INT TERM
  while :; do
    printf 'Choose a separate jPlay admin password (12-256 characters, input hidden): '
    stty -echo
    IFS= read -r password || { stty echo; exit 1; }
    printf '\nConfirm the jPlay admin password (input hidden): '
    IFS= read -r confirm || { stty echo; exit 1; }
    stty echo
    printf '\n'
    if [ "${#password}" -ge 12 ] && [ "${#password}" -le 256 ] && [ "$password" = "$confirm" ]; then break; fi
    echo 'Passwords must match and be at least 12 characters.'
  done
  trap - HUP INT TERM
  tmp=$(mktemp "$data/.bootstrap.XXXXXX")
  printf '%s' "$password" > "$tmp"
  unset password confirm
  chmod 600 "$tmp"; chown 1000:1000 "$tmp"
  mv "$tmp" "$secret"
fi
previous_monitor=
for monitor in jplay-traffic jplay-traffic-118; do
  if docker container inspect "$monitor" >/dev/null 2>&1; then
    if [ "$(docker inspect -f '{{.Config.Image}}' "$monitor")" = "$current" ]; then
      previous_monitor=$monitor
    elif [ "$(docker inspect -f '{{.State.Running}}' "$monitor")" = true ]; then
      echo 'A different monitor already exists.'; exit 1
    fi
  fi
done
# Only three files are visible. Check the mounts before pausing the running app.
set -- --mount "type=bind,src=$uplink/statistics/rx_bytes,dst=/run/jplay/rx_bytes,readonly" \
  --mount "type=bind,src=$uplink/statistics/tx_bytes,dst=/run/jplay/tx_bytes,readonly" \
  --mount "type=bind,src=$uplink/speed,dst=/run/jplay/speed,readonly"
docker run --rm --read-only --cap-drop=ALL --security-opt no-new-privileges "$@" "$image" node -e '
  const next=require("./network.cjs").sampler("/run/jplay");
  if(!next())process.exit(1);
  setTimeout(()=>{const s=next();if(!Number.isFinite(s?.rate))process.exit(1);console.log("Link Mbps",s.speed)},1000)'
renamed=no
started=no
rollback(){
  echo 'Upgrade interrupted. Restoring the previous app.' >&2
  if [ "$started" = yes ]; then docker rm -f jplay || true; fi
  if [ "$renamed" = yes ]; then docker rename "$backup" jplay;docker start jplay;fi
}
trap rollback EXIT
if [ "$existing" = yes ]; then
  docker rename jplay "$backup"; renamed=yes
  docker stop -t 20 "$backup"
fi
if [ -n "${JPLAY_ADMIN_PASSWORD:-}" ]; then
  export JPLAY_ADMIN_PASSWORD
  set -- "$@" -e JPLAY_ADMIN_PASSWORD
fi
docker create --name jplay --restart unless-stopped --read-only \
  --tmpfs /tmp:size=256m --cap-drop=ALL --security-opt no-new-privileges \
  --pids-limit 384 --log-opt max-size=10m --log-opt max-file=3 \
  "$@" -e JPLAY_FAST_SETUP_122=1 -e JPLAY_ADMIN_PASSWORD_FILE=/data/.admin-password -e JPLAY_TRAFFIC_DIR=/run/jplay \
  -p 192.168.8.119:4546:4546 -v "$data:/data" "$image"
unset JPLAY_ADMIN_PASSWORD
started=yes
docker start jplay
for n in $(seq 1 22); do
  if curl -fsS --max-time 2 http://192.168.8.119:4546/healthz 2>/dev/null | grep -Fq '"version":"0.20.127","ready":true,"monitor":true'; then
    trap - EXIT
    if [ -n "$previous_monitor" ]; then docker stop "$previous_monitor"; fi
    templates=/boot/config/plugins/dockerMan/templates-user
    if [ -d "$templates" ]; then
      if [ ! -e "$templates/my-jPlay.xml" ] || sed 's/jplay:0\.20\.12[0-6]</jplay:0.20.127</' "$templates/my-jPlay.xml" | cmp -s - my-jPlay.xml; then
        cp my-jPlay.xml "$templates/my-jPlay.xml"
      else
        echo 'An existing Unraid template was preserved. The new template is in the installer directory.'
      fi
    fi
    docker exec jplay node --no-warnings -e '
      const db=new (require("node:sqlite").DatabaseSync)("/data/jplay.db",{readOnly:true});
      const mode=db.prepare("SELECT value FROM meta WHERE id=?").get("adaptive_network")?.value;
      console.log("Adaptive networking",mode==="on"?"enabled by admin":"off");
      const get=k=>db.prepare("SELECT value FROM meta WHERE id=?").get(k)?.value;
      const limits=JSON.parse(get("server_limits_v2")||get("server_limits")||"{}");
      console.log("Queue configuration",get("background"),limits.limitGb,limits.parallel,limits.songs);
      console.log("Shared Android library",get("sync")?"linked":"waiting for link");
      db.close();' || echo 'Check the network preference in Admin.'
    echo 'jPlay 0.20.127 is ready in one container. Unlock Admin in Settings to change network speeds.'
    exit 0
  fi
  sleep 2
done
docker logs --tail 10 jplay
exit 1
