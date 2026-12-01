#!/usr/bin/env bash
# Deploy the field hockey game to the Unraid server as a Docker container.
#
# The site is built on this PC and copied with serve.py to /mnt/user/appdata/hockey/app on the
# server. A stock python:3.12-alpine container named "hockey" runs serve.py on the Docker network
# "goosnetproxy", where the cloudflared container picks it up as http://hockey:8766 (the public
# hostname is set on the tunnel in the Cloudflare dashboard). No port is opened on the server.
#
# The statistics stay in /mnt/user/appdata/hockey/data. The /admin password is made once, on the
# server, in /mnt/user/appdata/hockey/hockey.env (readable by root only); to see it:
#   ssh root@192.168.1.93 cat /mnt/user/appdata/hockey/hockey.env
#
# Usage, from the hockey folder:
#   bash deploy/unraid.sh                 # build, upload, (re)start
#   UNRAID=root@other-host bash deploy/unraid.sh
set -euo pipefail

UNRAID="${UNRAID:-root@192.168.1.93}"
KEY="${UNRAID_KEY:-$HOME/.ssh/aicost-unraid/id_ed25519}"
APPDATA=/mnt/user/appdata/hockey
NETWORK=goosnetproxy
IMAGE=python:3.12-alpine

cd "$(dirname "$0")/.."
ssh_unraid() { ssh -i "$KEY" -o BatchMode=yes -o ConnectTimeout=10 "$UNRAID" "$@"; }

echo "Building the site..."
npm run build >/dev/null
test -f dist/index.html

echo "Uploading to $UNRAID:$APPDATA ..."
ssh_unraid "mkdir -p $APPDATA/app $APPDATA/data && rm -rf $APPDATA/app/site.new && mkdir $APPDATA/app/site.new"
tar -C dist -cf - . | ssh_unraid "tar -C $APPDATA/app/site.new -xf -"
ssh_unraid "cat > $APPDATA/app/serve.py" < deploy/serve.py
ssh_unraid "rm -rf $APPDATA/app/site.old; if [ -d $APPDATA/app/site ]; then mv $APPDATA/app/site $APPDATA/app/site.old; fi; mv $APPDATA/app/site.new $APPDATA/app/site; rm -rf $APPDATA/app/site.old"

echo "Starting the container..."
ssh_unraid bash -s <<EOF
set -eu
# The /admin password: made once, kept across updates.
if [ ! -s $APPDATA/hockey.env ]; then
  (umask 077; printf 'HOCKEY_ADMIN_PASSWORD=%s\n' "\$(head -c 18 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')" > $APPDATA/hockey.env)
  echo "Made a new /admin password in $APPDATA/hockey.env"
fi
docker network inspect $NETWORK >/dev/null
docker rm -f hockey >/dev/null 2>&1 || true
docker run -d --name hockey \\
  --network $NETWORK \\
  --restart unless-stopped \\
  --memory 128m \\
  --env-file $APPDATA/hockey.env \\
  -e PYTHONUNBUFFERED=1 \\
  -v $APPDATA/app:/app:ro \\
  -v $APPDATA/data:/data \\
  --label net.unraid.docker.icon=https://raw.githubusercontent.com/KenGoossens/hockey/main/public/favicon.svg \\
  $IMAGE python /app/serve.py --host 0.0.0.0 --port 8766 --site /app/site --data /data >/dev/null
# Check it from the tunnel's side: another container on the same network asks http://hockey:8766/.
for i in 1 2 3 4 5 6 7 8 9 10; do
  if docker run --rm --network $NETWORK $IMAGE python -c "import urllib.request,sys; d=urllib.request.urlopen('http://hockey:8766/', timeout=3).read(); sys.exit(0 if b'id=\"app\"' in d else 1)" 2>/dev/null; then
    echo "hockey is serving http://hockey:8766/ on the $NETWORK network."
    exit 0
  fi
  sleep 1
done
echo "hockey did not answer:"; docker logs --tail 30 hockey; exit 1
EOF
