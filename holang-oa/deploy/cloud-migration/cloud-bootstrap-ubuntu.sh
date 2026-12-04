#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset BASH_ENV ENV CDPATH
base=/opt/holang-oa
state=/var/lib/holang-oa
db=$state/data/holang-crm.db
conf=/etc/holang-oa
vault=/var/backups/holang-oa
tool=/usr/local/sbin/holang-oa-cloud
unit=holang-oa.service
phase=$conf/restore-phase
gate=/etc/nginx/holang-oa-maintenance
app=holang-oa
builder=holang-build
die() { printf 'HOLANG OA: %s\n' "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die 'Run as root on a dedicated Ubuntu 22.04 x64 host.'
exec 9>/run/holang-oa-deploy.lock
flock -n 9 || die 'Another deployment, rollback or backup is active.'
scratch=
pending=0
old=
owned_link() {
  local link=$1 target
  [[ -L $link ]] || return 1
  target=$(readlink "$link")
  [[ $target =~ ^/opt/holang-oa/releases/[0-9a-f]{40}$ && -d $target && ! -L $target ]] || return 1
  printf '%s\n' "$target"
}
point() {
  ln -s "$1" "$base/.next-$$"
  mv -Tf "$base/.next-$$" "$2"
}
probe() {
  local listeners
  for ((tries=0;tries<60;tries++)); do
    listeners=$(ss -H -ltn 'sport = :3001' | awk '{print $4}')
    if [[ $listeners == 127.0.0.1:3001 ]] &&
      curl -fsS --max-time 2 --noproxy '*' http://127.0.0.1:3001/health 2>/dev/null |
        python3 -c 'import json,sys; assert json.load(sys.stdin)["status"]=="ok"' 2>/dev/null &&
      curl -fsS --max-time 2 --noproxy '*' http://127.0.0.1:3001/ | grep -qi '<!doctype html'; then return 0; fi
    sleep 1
  done
  return 1
}
finish() {
  local rc=$?
  trap - EXIT
  set +e
  if (( pending )); then
    systemctl stop "$unit"
    if [[ -n $old ]]; then
      point "$old" "$base/current" && systemctl start "$unit" && probe ||
        printf '%s\n' 'Previous release did not pass health check. Database retained; operator required.' >&2
    else
      unlink "$base/current" 2>/dev/null
    fi
    (( rc != 0 )) || rc=1
  fi
  if [[ -n $scratch ]]; then rm -rf -- "$scratch"; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

backup() {
  local folder before after
  [[ -f $db && ! -L $db && -f $conf/.env && ! -L $conf/.env ]] || die 'Shared state incomplete.'
  folder=$(mktemp -d "$vault/.pending-XXXXXXXX")
  before=$(business_tar | sha256sum)
  # SQLite and tar read application-controlled paths exclusively as the service user.
  runuser -u "$app" -- /bin/bash -eu -c '
    umask 077
    tmp=$(mktemp -d)
    trap '\''rm -rf -- "$tmp"'\'' EXIT
    sqlite3 -readonly -bail -cmd ".timeout 30000" "$1" ".backup $tmp/snapshot"
    test "$(sqlite3 -readonly -bail "$tmp/snapshot" "PRAGMA integrity_check;")" = ok
    sqlite3 -bail "$tmp/restored" ".restore $tmp/snapshot"
    result=$(sqlite3 -readonly -bail "$tmp/restored" "PRAGMA integrity_check; PRAGMA foreign_key_check;")
    test "$result" = ok
    cat "$tmp/snapshot"
  ' _ "$db" > "$folder/holang-crm.db"
  business_tar > "$folder/work.tar"
  business_archive verify < "$folder/work.tar"
  after=$(sha256sum < "$folder/work.tar")
  [[ $before == "$after" ]] || die 'Business files changed during database snapshot; no verified backup published. Retry.'
  if [[ -L $base/current ]]; then basename "$(owned_link "$base/current")" > "$folder/RELEASE"; else printf '%s\n' "${sha:?}" > "$folder/RELEASE"; fi
  (cd "$folder" && sha256sum holang-crm.db work.tar RELEASE > SHA256SUMS && sha256sum -c --status SHA256SUMS)
  mkdir -p "$vault/verified"
  backup_id="$(date -u +%Y%m%dT%H%M%SZ)-${folder##*.pending-}"
  mv -T "$folder" "$vault/verified/$backup_id"
  printf 'Verified backup: %s\n' "$backup_id"
}
business_archive() {
  runuser -u "$app" -- python3 -c '
import pathlib, shutil, sys, tarfile
seen = set()
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
    for entry in archive:
        name = entry.name.removeprefix("./").rstrip("/")
        if name in ("", ".") and entry.isdir(): continue
        parts = name.split("/")
        if name in seen or any(part in ("", ".", "..") or part.startswith(".env") for part in parts) or not (entry.isdir() or entry.isreg()):
            raise SystemExit("Unsupported business archive entry")
        seen.add(name)
        if sys.argv[1] == "verify": continue
        dest = pathlib.Path(*parts)
        if entry.isdir(): dest.mkdir(parents=True, exist_ok=True)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open("xb") as output: shutil.copyfileobj(archive.extractfile(entry), output)
' "$1"
}
business_tar() {
  runuser -u "$app" -- tar -C "$state/work" --one-file-system --format=gnu --sort=name \
    --exclude='.env' --exclude='.env.*' -cf - .
}
tls_status() {
  local domain
  domain=$(cat "$conf/domain")
  curl --silent --show-error --noproxy '*' --resolve "$domain:443:127.0.0.1" --max-time 10 \
    -o /dev/null -w '%{http_code}' "https://$domain/health"
}
verified() {
  [[ $1 =~ ^[0-9]{8}T[0-9]{6}Z-[A-Za-z0-9]{8}$ ]] || die 'Invalid verified backup ID.'
  python3 - "$vault/verified/$1" <<'PY'
import hashlib, re, stat, sys
from pathlib import Path
folder = Path(sys.argv[1])
def require(ok):
    if not ok: raise SystemExit("Snapshot verification failed")
for path in (folder, *folder.parents):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
names = ["holang-crm.db", "work.tar", "RELEASE"]
require(set(p.name for p in folder.iterdir()) == {*names, "SHA256SUMS"})
for name in [*names, "SHA256SUMS"]:
    info = (folder/name).lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o077 and info.st_nlink == 1)
checks = []
for name in names:
    digest = hashlib.sha256()
    with (folder/name).open("rb") as stream:
        for block in iter(lambda: stream.read(1024*1024), b""): digest.update(block)
    checks.append(digest.hexdigest() + "  " + name + "\n")
require((folder/"SHA256SUMS").read_bytes() == "".join(checks).encode())
require(re.fullmatch(rb"[0-9a-f]{40}\n", (folder/"RELEASE").read_bytes()))
PY
}
same_business() {
  cmp -s "$1/holang-crm.db" "$2/holang-crm.db" && cmp -s "$1/work.tar" "$2/work.tar"
}
approve_delta() {
  local from=$1 id=$2 review
  if ! same_business "$from" "$vault/verified/$backup_id"; then
    review=${OA_RESTORE_CURRENT_ID:-}
    [[ -n $review ]] || die "Data differs; NOT restored. Review current snapshot $backup_id; maintenance remains."
    verified "$review"
    same_business "$vault/verified/$review" "$vault/verified/$backup_id" ||
      die "New delta since review; NOT restored. Review $backup_id."
    [[ ${OA_RESTORE_TARGET_ID:-} == "$id" ]] || die 'Explicit approval must also name OA_RESTORE_TARGET_ID.'
  fi
}
exchange() {
  python3 - "$state" "$1" <<'PY'
import ctypes, os, sys
lib = ctypes.CDLL(None, use_errno=True)
if lib.renameat2(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 2):
    raise OSError(ctypes.get_errno(), "atomic state exchange failed")
for directory in {os.path.dirname(p) for p in sys.argv[1:]}:
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    os.fsync(fd)
    os.close(fd)
PY
}
set_phase() { printf '%s\n' "$1" > "$phase.new"; mv -Tf "$phase.new" "$phase"; sync -f "$conf"; }
ungate() {
  [[ $(tls_status) == 503 ]] || return 1
  rm -f "$conf/restore-paused"
  if ! systemctl start "$unit" || ! probe; then
    touch "$conf/restore-paused"; systemctl stop "$unit" || die 'Stop failed; do not exchange live state.'; return 1
  fi
  rm -f "$phase" "$gate"
}
restore_data() {
  [[ ${OA_WRITES_FENCED:-} == 1 ]] || die 'Confirm all other writers fenced: OA_WRITES_FENCED=1.'
  [[ ! -e $phase || $(cat "$phase") == paused ]] || die 'Interrupted exchange: inspect retained trees before resuming.'
  local id=$1 from="$vault/verified/$1" retained current
  verified "$id"
  current=$(owned_link "$base/current") || die 'No current release.'
  [[ $(cat "$from/RELEASE") == "${current##*/}" ]] || die 'Snapshot release differs; first select matching application.'
  touch "$gate" "$conf/restore-paused"
  set_phase paused
  systemctl stop "$unit"
  [[ $(tls_status) == 503 ]] || die 'HTTPS maintenance fence not verified; service remains stopped.'
  if pgrep -u "$app" >/dev/null || ss -H -ltn 'sport = :3001' | grep -q .; then die 'Another writer/listener remains; maintenance retained.'; fi
  backup
  verified "$backup_id"
  approve_delta "$from" "$id"
  retained=$(mktemp -d /var/lib/.holang-oa-preserved-XXXXXXXX)
  chmod 0711 "$retained"
  install -d -m 0755 "$retained/tree"
  for part in data work pm2; do install -d -o "$app" -g "$app" -m 0700 "$retained/tree/$part"; done
  install -o "$app" -g "$app" -m 0600 "$from/holang-crm.db" "$retained/tree/data/holang-crm.db"
  (cd "$retained/tree/data" && result=$(runuser -u "$app" -- sqlite3 -readonly -bail holang-crm.db 'PRAGMA integrity_check; PRAGMA foreign_key_check;') && [[ $result == ok ]]) || die 'Staged database failed validation.'
  (cd "$retained/tree/work" && business_archive unpack < "$from/work.tar")
  chmod 0700 "$retained"
  sync -f "$retained"
  printf 'Retained whole state tree (DB, sidecars, work): %s/tree; safety snapshot: %s\n' "$retained" "$backup_id"
  set_phase "exchanging $retained $id $backup_id"
  exchange "$retained/tree"
  if ! ungate; then
    touch "$gate" "$conf/restore-paused"
    systemctl stop "$unit" || die 'Stop failed; manual recovery required.'
    if pgrep -u "$app" >/dev/null; then die 'Writer remains; manual recovery required.'; fi
    exchange "$retained/tree"
    set_phase paused
    die 'Restore health failed; original tree restored, maintenance retained. Use --resume.'
  fi
  printf 'Data restore verified: %s. Do not restart source writers.\n' "$id"
}
switch_release() {
  local target=$1
  old=
  if [[ -e $base/current || -L $base/current ]]; then old=$(owned_link "$base/current") || die 'Invalid current release.'; fi
  if [[ $old != "$target" || $(systemctl is-active "$unit" || :) != active ]]; then
    pending=1
    systemctl stop "$unit"
    point "$target" "$base/current"
    systemctl start "$unit"
  fi
  probe || die 'Loopback, health or frontend check failed.'
}
case "${1:-}" in
  --restore-data) [[ $# == 2 ]] || exit 2; restore_data "$2"; exit 0 ;;
  --resume) [[ $# == 1 && -f $phase && $(cat "$phase") == paused ]] || die 'No safely paused restore.'; ungate; exit 0 ;;
esac
[[ ! -e $phase && ! -e $gate ]] || die 'Restore maintenance active.'
case "${1:-}" in
  --backup) [[ $# == 1 ]] || exit 2; backup; exit 0 ;;
  --rollback)
    [[ $# == 1 ]] || exit 2
    target=$(owned_link "$base/previous") || die 'No verified previous release.'
    backup
    switch_release "$target"
    [[ $(tls_status) == 200 ]] || die 'Rollback HTTPS probe failed.'
    if [[ -n $old && $old != "$target" ]]; then point "$old" "$base/previous"; fi
    pending=0
    printf 'Rollback healthy: %s; shared state retained.\n' "${target##*/}"
    exit 0 ;;
esac
[[ $# == 2 && $1 == /* ]] || die 'Usage: OA_SHA256SUMS_SHA256=<trusted hash> bash cloud-bootstrap-ubuntu.sh /absolute/private-bundle-dir ops-email'
bundle=$1
email=$2
domain=${OA_DOMAIN:-oa.holangchina.com}
[[ $domain =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$ && ${#domain} -le 253 ]] || die 'Invalid OA_DOMAIN.'
[[ $email =~ ^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,63}$ && $email != -* ]] || die 'Invalid operations email.'
[[ ${OA_SHA256SUMS_SHA256:-} =~ ^[a-f0-9]{64}$ ]] || die 'Supply SHA256SUMS digest from a separate trusted channel.'
[[ $(uname -m) == x86_64 ]] && grep -qx 'ID=ubuntu' /etc/os-release && grep -qx 'VERSION_ID="22.04"' /etc/os-release || die 'Ubuntu 22.04 x64 required.'
scratch=$(mktemp -d /var/tmp/holang-cloud-XXXXXXXX)
python3 - "$bundle" "$scratch" "$OA_SHA256SUMS_SHA256" <<'PY'
import hashlib, os, re, shutil, stat, sys
from pathlib import Path
src, dst = map(Path, sys.argv[1:3])
def need(ok):
    if not ok: raise SystemExit("Private bundle verification failed")
need(src.resolve() == src)
for path in (src, *src.parents):
    info = path.lstat()
    need(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
need(not src.stat().st_mode & 0o077)
names = {"release.tar", "holang-crm.db", "RELEASE", "SHA256SUMS"}
need(set(os.listdir(src)) == names)
for name in names:
    file = src / name
    info = file.lstat()
    need(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    shutil.copyfile(file, dst / name)
manifest = (dst / "SHA256SUMS").read_bytes()
need(hashlib.sha256(manifest).hexdigest() == sys.argv[3])
seen = set()
for line in manifest.decode("ascii").splitlines():
    match = re.fullmatch(r"([0-9a-f]{64}) [ *](release\.tar|holang-crm\.db|RELEASE)", line)
    need(match and match[2] not in seen)
    seen.add(match[2])
    digest = hashlib.sha256()
    with (dst / match[2]).open("rb") as stream:
        for block in iter(lambda: stream.read(1024*1024), b""): digest.update(block)
    need(digest.hexdigest() == match[1])
need(seen == names - {"SHA256SUMS"})
need(re.fullmatch(rb"[0-9a-f]{40}\n", (dst / "RELEASE").read_bytes()))
PY
sha=$(cat "$scratch/RELEASE")
digest=$(sha256sum "$scratch/release.tar" | cut -d' ' -f1)
target=$base/releases/$sha

if [[ ! -e $db && ${OA_SOURCE_FENCED:-} != 1 ]]; then die 'First install requires OA_SOURCE_FENCED=1: fence all source writes first, then export the final online snapshot; never run two live writers.'; fi
export DEBIAN_FRONTEND=noninteractive
if ! dpkg-query -W -f='${Status}' nginx 2>/dev/null | grep -qx 'install ok installed'; then
  systemctl mask --runtime nginx.service
fi
apt-get update -qq
apt-get install -y ca-certificates curl gnupg build-essential python3 sqlite3 openssl nginx certbot cron iptables
if ! /usr/bin/node -p 'process.versions.node.split(".")[0]' 2>/dev/null | grep -qx 24; then
  curl --proto '=https' -fsSLo "$scratch/node.key" https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key
  fingerprint=$(gpg --batch --show-keys --with-colons "$scratch/node.key" | awk -F: '$1=="pub"{p=1} $1=="fpr"&&p{print $10;p=0}')
  [[ $fingerprint == 6F71F525282841EEDAF851B42F59B5F99B1BE0B4 ]] || die 'Unexpected NodeSource signing key.'
  gpg --batch --dearmor < "$scratch/node.key" > "$scratch/node.gpg"
  install -m 0644 "$scratch/node.gpg" /usr/share/keyrings/holang-nodesource.gpg
  echo 'deb [arch=amd64 signed-by=/usr/share/keyrings/holang-nodesource.gpg] https://deb.nodesource.com/node_24.x nodistro main' > /etc/apt/sources.list.d/holang-node24.list
  chmod 0644 /etc/apt/sources.list.d/holang-node24.list
  apt-get update -qq
  apt-get install -y nodejs
fi
[[ $(/usr/bin/node -p 'process.versions.node.split(".")[0]') == 24 ]] || die 'Node 24 required.'
install -d -m 0755 "$base" "$base/releases"
install -d -m 0700 "$conf" "$vault"
install -d -m 0755 "$state"
for user in "$app" "$builder"; do
  if ! id "$user" >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
  fi
  [[ $(id -u "$user") != 0 && $(id -Gn "$user") == "$user" && $(getent passwd "$user" | cut -d: -f7) == /usr/sbin/nologin ]] || die 'Unsafe existing service identity.'
done
for part in data work pm2; do
  [[ ! -L $state/$part ]] || die 'Invalid state directory.'
  install -d -m 0700 -o "$app" -g "$app" "$state/$part"
done
install -d -o "$app" -g "$app" -m 0700 /var/lib/holang-oa-private
if [[ -e $db || -L $db ]]; then
  [[ -f $db && ! -L $db && -f $conf/.env && ! -L $conf/.env ]] || die 'Existing system incomplete; do not reseed.'
elif [[ -e $conf/seeded || -L $base/current || -e $db-wal || -e $db-shm || -e $db-journal ]]; then
  die 'Existing database missing or sidecars present; manual recovery required.'
fi
if [[ -e $conf/domain ]]; then [[ $(cat "$conf/domain") == "$domain" ]] || die 'Domain change requires separate approval.'; fi
if [[ -e $target ]]; then
  [[ -d $target && ! -L $target && -f $conf/release-$sha && $(cat "$conf/release-$sha") == "$digest" ]] || die 'Release collision; inspect before retry.'
else
  stage=$(mktemp -d "$base/releases/.build-XXXXXXXX")
  chown "$builder:$builder" "$stage"
  chmod 0755 "$stage"
  runuser -u "$builder" -- python3 -c '
import os, pathlib, shutil, sys, tarfile
root = pathlib.Path(sys.argv[1])
seen = set()
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|") as archive:
    for entry in archive:
        name = entry.name.removeprefix("./").rstrip("/")
        if name in ("", ".") and entry.isdir(): continue
        parts = name.split("/")
        if (name in seen or any(p in ("", ".", "..", "node_modules", ".git", "dist", "outputs") or p.startswith(".env")
              or p.lower().endswith((".db", ".db-wal", ".db-shm", ".sqlite", ".pem", ".key"))
              or p.lower()=="first_login_handoff.txt" for p in parts)
            or not (parts[0] in ("backend", "deploy") or parts[:2]==["packages","oa"] or name=="packages" and entry.isdir())
            or not (entry.isdir() or entry.isreg())): raise SystemExit("Unsafe release archive")
        seen.add(name)
        destination = root.joinpath(*parts)
        if entry.isdir(): destination.mkdir(parents=True, exist_ok=True)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with destination.open("xb") as out: shutil.copyfileobj(archive.extractfile(entry), out)
' "$stage" < "$scratch/release.tar"
  systemd-run --quiet --wait --collect --pipe --uid="$builder" --working-directory="$stage" \
    -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
    -p "ReadWritePaths=$stage" -p UMask=0022 \
    /usr/bin/env -i PATH=/usr/bin:/bin HOME=/tmp CI=true PUPPETEER_SKIP_DOWNLOAD=true \
    DATABASE_URL=file:/tmp/holang-build-only.sqlite /bin/bash -eu -c '
      umask 022
      (cd backend && npm ci --include=dev --include=optional && node -e "require(\"bcrypt\")" && ./node_modules/.bin/prisma generate && ./node_modules/.bin/tsc)
      (cd packages/oa && npm ci --include=dev --include=optional && node -e "require(\"@rollup/rollup-linux-x64-gnu\");require(\"esbuild\").transformSync(\"1\")" && npm run build)
      npm install --prefix .supervisor --ignore-scripts --no-audit --no-fund pm2@6.0.8
      test -s backend/dist/index.js && test -s packages/oa/dist/index.html
      test -f .supervisor/node_modules/pm2/bin/pm2-runtime
      test -z "$(find packages/oa/dist -type l -print -quit)"
    ' </dev/null
  # Freeze build outputs; application and cron never run package code as root.
  chown -hR root:root "$stage"
  chmod -R u=rwX,go=rX "$stage"
  mv -T "$stage" "$target"
  printf '%s\n' "$digest" > "$conf/release-$sha"
fi

if [[ ! -e $conf/.env ]]; then
  [[ ! -L $conf/.env ]] || die 'Invalid environment file.'
  { printf 'JWT_SECRET='; openssl rand -hex 48; printf 'EMAIL_CRED_ENCRYPTION_KEY='; openssl rand -hex 32; } > "$conf/.env.new"
  chmod 0600 "$conf/.env.new"
  mv -T "$conf/.env.new" "$conf/.env"
fi
[[ -f $conf/.env && ! -L $conf/.env && $(stat -c %u "$conf/.env") == 0 ]] || die 'Environment must be a private root-owned regular file.'
chmod 0600 "$conf/.env"
if [[ ! -e $db ]]; then
  seed_dir=$(mktemp -d "$state/.initial-XXXXXXXX")
  chmod 0711 "$seed_dir"
  seed=$seed_dir/snapshot
  install -o root -g "$app" -m 0440 "$scratch/holang-crm.db" "$seed"
  uri="file:$seed?immutable=1"
  [[ $(runuser -u "$app" -- sqlite3 -readonly -bail "$uri" 'PRAGMA integrity_check;') == ok ]] || die 'Seed integrity failed.'
  violations=$(runuser -u "$app" -- sqlite3 -readonly -bail "$uri" 'PRAGMA foreign_key_check;')
  [[ -z $violations ]] || die 'Seed foreign keys failed.'
  [[ $(runuser -u "$app" -- sqlite3 -readonly -bail "$uri" "SELECT EXISTS(SELECT 1 FROM users WHERE role='ADMIN' AND isActive=1);") == 1 ]] || die 'Seed lacks active administrator.'
  chown "$app:$app" "$seed"
  chmod 0600 "$seed"
  ln -T "$seed" "$db"
  unlink "$seed"
  rmdir "$seed_dir"
fi
touch "$conf/seeded"
printf '%s\n' "$domain" > "$conf/domain"
backup

install -d -m 0755 /usr/local/libexec /var/www/holang-acme
install -m 0700 "$0" "$tool.new"
mv -Tf "$tool.new" "$tool"
cat > /usr/local/libexec/holang-oa-port-guard <<'GUARD'
#!/bin/bash
set -eu
for firewall in /usr/sbin/iptables /usr/sbin/ip6tables; do
  rule=(! -i lo -p tcp --dport 3001 -j DROP)
  "$firewall" -w -C INPUT "${rule[@]}" 2>/dev/null || "$firewall" -w -I INPUT 1 "${rule[@]}"
done
GUARD
chmod 0700 /usr/local/libexec/holang-oa-port-guard
cat > /etc/systemd/system/holang-oa-port-guard.service <<'UNIT'
[Unit]
Description=Refuse non-loopback OA backend connections
Before=holang-oa.service
[Service]
Type=oneshot
ExecStart=/usr/local/libexec/holang-oa-port-guard
RemainAfterExit=yes
UNIT
cat > /etc/systemd/system/holang-oa.service <<UNIT
[Unit]
Description=HOLANG OA (unprivileged PM2)
Requires=holang-oa-port-guard.service
ConditionPathExists=!$conf/restore-paused
After=network.target holang-oa-port-guard.service
[Service]
User=$app
Group=$app
WorkingDirectory=$state/work
EnvironmentFile=$conf/.env
ExecStart=/usr/bin/env NODE_ENV=production HOME=$state/pm2 PM2_HOME=$state/pm2 PORT=3001 OA_BIND_HOST=127.0.0.1 OA_TRUST_LOOPBACK_PROXY=1 DATABASE_URL=file:$db FRONTEND_URL=https://$domain API_CONFIG_DIR=/var/lib/holang-oa-private /usr/bin/node $base/current/.supervisor/node_modules/pm2/bin/pm2-runtime start $base/current/backend/dist/index.js --name holang-oa
Restart=on-failure
RestartSec=3
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
CapabilityBoundingSet=
ReadWritePaths=$state/data $state/work $state/pm2 /var/lib/holang-oa-private
[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 /etc/systemd/system/holang-oa{,-port-guard}.service
systemctl daemon-reload
systemctl start holang-oa-port-guard.service
site=/etc/nginx/sites-available/holang-oa
enabled=/etc/nginx/sites-enabled/holang-oa
if [[ -e $site ]] && ! grep -Fxq '# Managed by holang-oa-cloud' "$site"; then die 'Unmanaged nginx site; refusing overwrite.'; fi
if [[ -L /etc/nginx/sites-enabled/default && $(readlink -f /etc/nginx/sites-enabled/default) == /etc/nginx/sites-available/default ]]; then
  unlink /etc/nginx/sites-enabled/default
fi
if [[ -e $enabled || -L $enabled ]]; then [[ -L $enabled && $(readlink -f "$enabled") == "$site" ]] || die 'Unexpected nginx site link.'; fi
http_config() {
  cat <<NGINX
# Managed by holang-oa-cloud
server {
  listen 80;
  listen [::]:80;
  server_name $domain;
  access_log off;
  location ^~ /.well-known/acme-challenge/ { root /var/www/holang-acme; try_files \$uri =404; }
  location / { $1 }
}
NGINX
}
if [[ ! -e $site ]]; then http_config 'return 404;' > "$site"; fi
[[ -L $enabled ]] || ln -s "$site" "$enabled"
systemctl unmask --runtime nginx.service
nginx -t
systemctl enable --now nginx
systemctl reload nginx
certbot certonly --webroot -w /var/www/holang-acme --non-interactive --agree-tos \
  --keep-until-expiring --cert-name "$domain" -d "$domain" --email "$email"
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/holang-nginx <<'RENEW'
#!/bin/sh
/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
RENEW
chmod 0700 /etc/letsencrypt/renewal-hooks/deploy/holang-nginx
systemctl enable --now certbot.timer
if [[ ! -L $base/current ]] && ss -H -ltn 'sport = :3001' | grep -q .; then die 'Unmanaged listener on 3001.'; fi
switch_release "$target"
http_config "return 308 https://$domain\$request_uri;" > "$scratch/site"
cat >> "$scratch/site" <<NGINX
server {
  listen 443 ssl http2;
  listen [::]:443 ssl http2;
  server_name $domain;
  access_log off;
  ssl_certificate /etc/letsencrypt/live/$domain/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$domain/privkey.pem;
  ssl_protocols TLSv1.2 TLSv1.3;
  add_header Strict-Transport-Security "max-age=31536000" always;
  client_max_body_size 10m;
  location / {
    if (-f $gate) { return 503; }
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host $domain;
    proxy_set_header X-Real-IP \$remote_addr;
    proxy_set_header X-Forwarded-For \$remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-Host $domain;
    proxy_set_header Forwarded "";
  }
}
NGINX
cp "$site" "$scratch/prior-site"
install -m 0644 "$scratch/site" "$site.new"
mv -T "$site.new" "$site"
if ! nginx -t || ! systemctl reload nginx ||
   ! curl --noproxy '*' --resolve "$domain:443:127.0.0.1" -fsS --max-time 10 "https://$domain/health" |
     python3 -c 'import json,sys; assert json.load(sys.stdin)["status"]=="ok"'; then
  install -m 0644 "$scratch/prior-site" "$site"
  nginx -t && systemctl reload nginx
  die 'TLS verification failed.'
fi
systemctl enable "$unit"
printf 'SHELL=/bin/sh\nPATH=/usr/sbin:/usr/bin:/sbin:/bin\n17 2 * * * root %s --backup\n' "$tool" > /etc/cron.d/holang-oa-backup
chmod 0644 /etc/cron.d/holang-oa-backup
systemctl enable --now cron
if [[ -n $old && $old != "$target" ]]; then point "$old" "$base/previous"; fi
pending=0
printf 'Verified release %s, https://%s; source must remain fenced.\n' "$sha" "$domain"
