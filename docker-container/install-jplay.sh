#!/bin/sh
set -eu
umask 077
cd /mnt/user/appdata/jplay-install-179
test "$#" = 1
printf '%s  jplay-0.20.179.tar\n' "$1" | sha256sum -c -
docker load -i jplay-0.20.179.tar
data=/mnt/user/appdata/jplay/data
queue=/mnt/user/appdata/jplay/queue
if [ ! -e "$queue" ]; then
  mkdir -m 700 "$queue"; chown 1000:1000 "$queue"
fi
test -d "$queue" && test ! -L "$queue" && test "$(stat -c %u "$queue")" = 1000 || exit 1
image=jplay:0.20.179
backup=jplay-before-179
if [ ! -e "$data" ]; then
  mkdir -p "$data"; chown 1000:1000 "$data"
fi
test -d "$data" && test ! -L "$data" && test "$(stat -c %u "$data")" = 1000 || exit 1
uplink=$(readlink -f /sys/class/net/bond0)
test -r "$uplink/statistics/rx_bytes" && test -r "$uplink/statistics/tx_bytes" && test -r "$uplink/speed" || { echo 'Missing bond0 counters.' >&2; exit 1; }
existing=no
unset JPLAY_ADMIN_PASSWORD
current=none
check_storage(){
  test "$(docker inspect -f '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "bind") .RW}}{{.Source}}{{end}}{{end}}' jplay)" = "$data"
}
wait_ready(){
  check_storage || { echo 'Persistent /data mount missing or read-only.' >&2; return 1; }
  for n in $(seq 1 22); do
    if curl -fsS --max-time 2 http://192.168.8.119:4546/healthz 2>/dev/null |
      docker exec -i jplay node --no-warnings -e '
        try {
          const h=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
          if(h.app!=="jPlay"||h.version!=="0.20.179"||
             h.ready!==true||h.monitor!==true)process.exit(1);
          const db=new (require("node:sqlite").DatabaseSync)("/data/jplay.db",{readOnly:true});
          const names=new Set(db.prepare("PRAGMA table_info(accounts)").all().map(row=>row.name));
          db.close();
          if(!["avatar","password_changed_at","display_name"].every(name=>names.has(name)))process.exit(1);
          const trusted=(process.env.JPLAY_TRUSTED_PROXIES||"").split(",").some(ip=>require("node:net").isIP(ip.trim()));
          if(!h.cityLookup)process.exit(1);
          console.log(h.tunnelVerified?"Tunnel verified":trusted?"Trusted tunnel configured":"Tunnel verification pending");
        } catch { process.exit(1); }' 2>/dev/null; then
      echo 'Profile storage verified'
      return 0
    fi
    sleep 2
  done
  echo 'jPlay version, network or storage verification failed.' >&2
  return 1
}
if docker container inspect jplay >/dev/null 2>&1; then
  current=$(docker inspect -f '{{.Config.Image}}' jplay)
  check_storage
  if [ "$current" = "$image" ]; then
    if [ "$(docker inspect -f '{{.Image}}' jplay)" = "$(docker image inspect -f '{{.Id}}' "$image")" ]; then
      docker start jplay
      wait_ready
      exit 0
    fi
  fi
  case "$current" in
    jplay:0.20.11[6-9]|jplay:0.20.12[0-9]|jplay:0.20.13[0-9]|jplay:0.20.14[0-9]|jplay:0.20.15[0-9]|jplay:0.20.16[0-9]|jplay:0.20.17[0-8]|jplay:0.20.175-account-switch|jplay:0.20.175-shared-lookup|jplay:0.20.174-catalog-recovery|jplay:0.20.173-fresh50|jplay:0.20.173-sync1|jplay:0.20.172-alg32|jplay:0.20.166-bbcdd98) ;;
    *) echo "Unexpected current image $current"; exit 1 ;;
  esac
  # Keep older rollback containers when installing another build of this tag.
  n=0
  while docker container inspect "$backup" >/dev/null 2>&1; do
    n=$((n+1))
    if [ "$n" -gt 100 ]; then echo 'Too many previous backups. Review them before updating.' >&2; exit 1; fi
    backup="jplay-before-179-$n"
  done
  # Forward an existing Unraid override by environment name only. Keep it
  # out of installer logs, command arguments and the persistent file.
  override=$(docker inspect -f '{{range .Config.Env}}{{if eq (index (split . "=") 0) "JPLAY_ADMIN_PASSWORD"}}{{println .}}{{end}}{{end}}' jplay)
  JPLAY_ADMIN_PASSWORD=${override#JPLAY_ADMIN_PASSWORD=}
  # Explicit settings, even a deliberately empty list, take precedence.
  # Never carry a previously auto-detected IP across an upgrade unchecked.
  if [ "${JPLAY_TRUSTED_PROXIES+x}" != x ] &&
     [ "$(docker inspect -f '{{index .Config.Labels "cc.jplay.tunnel-auto"}}' jplay)" != yes ]; then
    override=$(docker inspect -f '{{range .Config.Env}}{{if eq (index (split . "=") 0) "JPLAY_TRUSTED_PROXIES"}}{{println .}}{{end}}{{end}}' jplay)
    case "$override" in JPLAY_TRUSTED_PROXIES=*) JPLAY_TRUSTED_PROXIES=${override#JPLAY_TRUSTED_PROXIES=} ;; esac
  fi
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
if [ "${JPLAY_TRUSTED_PROXIES+x}" != x ]; then
  JPLAY_TRUSTED_PROXIES=
  set -- "$@" --label cc.jplay.tunnel-auto=yes
fi
export JPLAY_TRUSTED_PROXIES
set -- "$@" -e JPLAY_TRUSTED_PROXIES -e JPLAY_VERIFY_TUNNEL=1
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
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m --cap-drop=ALL --security-opt no-new-privileges \
  --pids-limit 384 --log-opt max-size=10m --log-opt max-file=3 \
  "$@" -e JPLAY_FAST_SETUP_122=1 -e JPLAY_ADMIN_PASSWORD_FILE=/data/.admin-password -e JPLAY_TRAFFIC_DIR=/run/jplay \
  -e JPLAY_ALLOWED_HOSTS=192.168.8.119,jplay.jymedia.cc,tower,tower.local -e JPLAY_DATA_HOST="$data" -e JPLAY_QUEUE_HOST="$queue" -v "$queue:/storage" \
  -p 192.168.8.119:4546:4546 -v "$data:/data" "$image"
unset JPLAY_ADMIN_PASSWORD JPLAY_TRUSTED_PROXIES
started=yes
docker start jplay
wait_ready
trap - EXIT
if [ -n "$previous_monitor" ]; then docker stop "$previous_monitor"; fi
templates=/boot/config/plugins/dockerMan/templates-user
template=$templates/my-jPlay.xml
if [ -d "$templates" ]; then
  if [ ! -e "$template" ] && [ ! -L "$template" ]; then
    cp my-jPlay.xml "$template"
  elif [ -f "$template" ] && [ ! -L "$template" ] &&
       grep -Eq '<Repository>jplay:0\.20\.(11[6-9]|12[0-9]|13[0-9]|14[0-9]|15[0-9]|16[0-9]|17[0-8]|175-account-switch|175-shared-lookup|174-catalog-recovery|173-fresh50|173-sync1|172-alg32|166-bbcdd98)</Repository>' "$template"; then
    # Keep custom values (including masked settings) out of the terminal.
    sed -Ei 's#<Repository>jplay:0\.20\.(11[6-9]|12[0-9]|13[0-9]|14[0-9]|15[0-9]|16[0-9]|17[0-8]|175-account-switch|175-shared-lookup|174-catalog-recovery|173-fresh50|173-sync1|172-alg32|166-bbcdd98)</Repository>#<Repository>jplay:0.20.179</Repository>#' "$template"
    for variable in JPLAY_TRUSTED_PROXIES JPLAY_VERIFY_TUNNEL JPLAY_ALLOWED_HOSTS; do
      if grep -Fq "Target=\"$variable\"" "$template"; then continue; fi
      updated=$(mktemp "$templates/.jplay-template.XXXXXX")
      awk -v var="$variable" 'NR==FNR {if(index($0,var))field=$0; next}
           /<\/Container>/ && field {print field} {print}' my-jPlay.xml "$template" > "$updated"
      mv "$updated" "$template"
    done
  else
    echo 'An existing Unraid template was preserved. The new template is in the installer directory.'
  fi
fi
echo 'jPlay 0.20.179 is ready.'
