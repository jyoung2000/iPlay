#!/bin/sh
set -eu
umask 077
cd /mnt/user/appdata/jplay-install-128
test "$#" = 1
printf '%s  jplay-0.20.128.tar\n' "$1" | sha256sum -c -
docker load -i jplay-0.20.128.tar
data=/mnt/user/appdata/jplay/data
image=jplay:0.20.128
backup=jplay-before-128
if [ ! -e "$data" ]; then
  mkdir -p "$data"; chown 1000:1000 "$data"
fi
test -d "$data" && test ! -L "$data" && test "$(stat -c %u "$data")" = 1000 || exit 1
uplink=$(readlink -f /sys/class/net/bond0)
test -r "$uplink/statistics/rx_bytes" && test -r "$uplink/statistics/tx_bytes" && test -r "$uplink/speed" || { echo 'Missing bond0 counters.' >&2; exit 1; }
existing=no
unset JPLAY_ADMIN_PASSWORD
current=none
# jPlay runs on the default bridge. Trust a single identifiable local tunnel
# on that bridge only. Never inspect its command, environment, mounts or logs.
detect_tunnel(){
  candidates=$(docker ps --no-trunc --filter status=running --filter network=bridge --format '{{.ID}} {{.Image}}' 2>/dev/null) || return 0
  tunnel=$(printf '%s\n' "$candidates" |
    awk 'NF==2 && length($1)==64 && $1~/^[a-f0-9]+$/ &&
      $2~/^(docker\.io\/)?cloudflare\/cloudflared(:[A-Za-z0-9_][A-Za-z0-9_.-]*)?(@sha256:[a-f0-9]{64})?$/ {print $1}')
  case "$tunnel" in ''|*[!a-f0-9]*) return 0 ;; esac
  endpoint=$(docker inspect --type container --format '{{with index .NetworkSettings.Networks "bridge"}}{{.IPAddress}}{{end}}' "$tunnel" 2>/dev/null) || return 0
  case "$endpoint" in ''|*[!0-9.]*) return 0 ;; esac
  printf '%s\n' "$endpoint" |
    awk -F. 'NF==4 && $1>0 && $1<224 && $1!=127 {
      for(i=1;i<=4;i++)if($i!~/^[0-9]+$/||$i+0>255||length($i)>3)exit
      print
    }'
}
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
          if(h.app!=="jPlay"||h.version!=="0.20.128"||
             h.ready!==true||h.monitor!==true)process.exit(1);
          const db=new (require("node:sqlite").DatabaseSync)("/data/jplay.db",{readOnly:true});
          const names=new Set(db.prepare("PRAGMA table_info(accounts)").all().map(row=>row.name));
          db.close();
          if(!["avatar","password_changed_at","display_name"].every(name=>names.has(name)))process.exit(1);
          const trusted=(process.env.JPLAY_TRUSTED_PROXIES||"").split(",").some(ip=>require("node:net").isIP(ip.trim()));
          console.log(trusted?"Trusted tunnel configured":"Direct connections only");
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
    test "$(docker inspect -f '{{.Image}}' jplay)" = "$(docker image inspect -f '{{.Id}}' "$image")"
    docker start jplay
    wait_ready
    exit 0
  fi
  case "$current" in
    jplay:0.20.11[6-9]|jplay:0.20.12[0-7]) ;;
    *) echo "Unexpected current image $current"; exit 1 ;;
  esac
  if docker container inspect "$backup" >/dev/null 2>&1; then echo 'Backup already present.'; exit 1; fi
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
  JPLAY_TRUSTED_PROXIES=$(detect_tunnel) || JPLAY_TRUSTED_PROXIES=
  set -- "$@" --label cc.jplay.tunnel-auto=yes
fi
export JPLAY_TRUSTED_PROXIES
set -- "$@" -e JPLAY_TRUSTED_PROXIES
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
       grep -Eq '<Repository>jplay:0\.20\.(11[6-9]|12[0-7])</Repository>' "$template"; then
    # Keep custom values (including masked settings) out of the terminal.
    sed -Ei 's#<Repository>jplay:0\.20\.(11[6-9]|12[0-7])</Repository>#<Repository>jplay:0.20.128</Repository>#' "$template"
    if ! grep -Fq 'Target="JPLAY_TRUSTED_PROXIES"' "$template"; then
      updated=$(mktemp "$templates/.jplay-template.XXXXXX")
      awk 'NR==FNR {if(/Target="JPLAY_TRUSTED_PROXIES"/)field=$0; next}
           /<\/Container>/ && field {print field} {print}' my-jPlay.xml "$template" > "$updated"
      mv "$updated" "$template"
    fi
  else
    echo 'An existing Unraid template was preserved. The new template is in the installer directory.'
  fi
fi
echo 'jPlay 0.20.128 is ready.'
