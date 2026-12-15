# Self-hosting an AI agent on a Linux VPS, the boring way

**Docker Compose, a non-root user, a firewall, automatic HTTPS, secrets in an env file, and backups you have actually restored.**

An AI agent that holds an LLM API key, talks to the internet and writes to disk is not a toy. If you leave it open, somebody will find it. I've been running Linux servers since 2007, and my homelab (Ubuntu, Incus containers, Ansible with Semaphore and AWX on k3s) taught me one rule: boring setups survive. This is my boring setup for one small VPS. Everything here is in this repo, so you can clone it instead of copy-pasting from a blog.

## What we're building

- A tiny example agent service (`app/`, plain Node, no dependencies). It sends a message to any OpenAI-compatible API and logs the chat in SQLite. Swap in your own agent later.
- **Caddy** in front, which gets and renews HTTPS certificates by itself.
- A non-root user, key-only SSH and a firewall.
- Secrets in one `chmod 600` file.
- Nightly backups, plus the command to restore them.

Five rules I follow:
1. Only the front door is public. The app is not.
2. Nothing runs as root.
3. Secrets live in one file that never touches git.
4. Images are pinned. I update on purpose.
5. A backup is not real until I've restored it.

> Tested on a fresh Ubuntu 24.04 system container (Incus) with Docker 29 and Compose v5. A container can't prove everything, so I only syntax-checked real Let's Encrypt issuance, ufw enforcement and the Cloudflare Tunnel. Check those on your VPS.

## 1. A non-root user and key-only SSH

Log in as root once, then:

~~~bash
adduser deploy
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
~~~

Now lock SSH down. Name the file `00-`, not `99-`:

~~~bash
cat > /etc/ssh/sshd_config.d/00-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
sshd -t && systemctl restart ssh
sshd -T | grep -E '^(permitrootlogin|passwordauthentication)'
~~~

Why `00-`? OpenSSH keeps the **first** value it reads. Many providers ship a `50-cloud-init.conf` with `PasswordAuthentication yes`. With a `99-` file, that one wins and you think you're safe. I reproduced this: `sshd -T` still said `yes`. Always check with `sshd -T`.

**Before you close the root session**, open a second terminal and log in as `deploy`. Locking yourself out of a VPS is a rite of passage. Skip it.

## 2. The firewall

~~~bash
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp   # HTTP/3
ufw enable
~~~

If you use the Cloudflare Tunnel (below), skip the 80 and 443 lines. Swap `allow OpenSSH` for `limit OpenSSH` if you want rate limiting.

**The gotcha:** Docker publishes ports by editing iptables itself, and that can bypass ufw rules. Docker's own docs say so. So ufw is not what protects your containers. What protects them is that only Caddy publishes ports, and the app uses `expose`, not `ports`. If you ever add a database, bind it to `127.0.0.1:5432:5432` or don't publish it at all.

## 3. Docker, from Docker's own repo

Ubuntu's own `docker.io` package is fine for tinkering, but I want current Docker and Compose straight from upstream. Use the official apt repo (check Docker's install docs for the current commands):

~~~bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker deploy   # log out and back in
~~~

Honest note: the `docker` group is root-equivalent. On a one-admin box I accept that. On a shared box, look at rootless Docker.

## 4. The stack

~~~bash
git clone https://github.com/Nels28/self-hosting-ai-agent-vps.git agent && cd agent
~~~

Why Caddy and not nginx plus certbot? Fewer moving parts. One small file, certificates handled for you, and renewals that don't depend on a cron job you forgot about. Not a religion, it's just less to maintain on a box I want to forget about.

The important parts of `compose.yaml` (excerpt; the repo has the full file, including healthchecks and log limits):

~~~yaml
  app:
    build: ./app
    environment:               # only what the app needs
      APP_TOKEN: ${APP_TOKEN:?set APP_TOKEN in .env}
      LLM_API_KEY: ${LLM_API_KEY:?set LLM_API_KEY in .env}
    expose: ["3000"]           # NOT published on the host
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    volumes: [agent_data:/data]
  caddy:
    image: caddy:2.11.9-alpine # pinned
    ports: ["80:80", "443:443", "443:443/udp"]
~~~

The container runs as the `node` user (uid 1000), has a read-only filesystem, no Linux capabilities, and only `/data` is writable. If someone breaks the app, they land in a very small room.

And the site block of the `Caddyfile` (the repo version also has a commented-out staging CA line):

~~~
{$DOMAIN} {
	encode zstd gzip

	# "app" is the compose service name. Docker's internal DNS resolves it.
	reverse_proxy app:3000

	request_body {
		max_size 64KB
	}

	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "no-referrer"
		-Server
	}
}
~~~

That's all it takes for HTTPS: point your domain's DNS at the server, and Caddy fetches a Let's Encrypt certificate and renews it. Keep the `caddy_data` volume, because the certs live there.

## 5. Secrets

~~~bash
cp .env.example .env && chmod 600 .env
openssl rand -hex 32     # use this for APP_TOKEN
nano .env                # DOMAIN, LLM_API_KEY, LLM_MODEL
~~~

`.env` is in `.gitignore`. Compose only passes the variables you name, so the app never sees your tunnel token. Be realistic: anyone in the `docker` group can read these values with `docker inspect`. An env file is fine for one box with one admin. It is not a vault.

The agent requires a bearer token because an open endpoint in front of your LLM key is a free credit card for strangers.

## 6. Start it and poke it

~~~bash
docker compose config -q && docker compose up -d --build
docker compose ps         # app should say (healthy)
curl -i https://agent.example.com/healthz
curl -s -X POST https://agent.example.com/chat \
  -H "Authorization: Bearer $APP_TOKEN" -H 'content-type: application/json' \
  -d '{"message":"hello"}'
~~~

In my test, with Caddy's local CA on `localhost`: no token gave 401, a wrong token 401, a good token a reply, a 70 KB body 413, and the app's port wasn't reachable from the host. Testing a new domain? Uncomment the staging CA line in the Caddyfile so you don't hit Let's Encrypt rate limits.

## Option B: a Cloudflare Tunnel instead of Caddy

No inbound ports at all. In the Cloudflare dashboard, create a tunnel and point its public hostname at `http://app:3000`. Then in `.env`:

~~~bash
COMPOSE_PROFILES=tunnel
TUNNEL_TOKEN=...
~~~

Run `docker compose up -d` and close 80 and 443 in ufw. I checked the compose config renders and publishes nothing, but I couldn't test a live tunnel here.

## 7. Backups, and the restore

`scripts/backup.sh` takes a consistent SQLite snapshot of the running app (`VACUUM INTO`, plus an integrity check), gzips it, and deletes anything older than 14 days. Copying a live database file can leave you with a backup that's missing data or broken.

~~~bash
./scripts/backup.sh
crontab -e
# 17 3 * * * cd /home/deploy/agent && ./scripts/backup.sh >> backups/backup.log 2>&1
~~~

Cron ran it fine in my test. Now the part people skip, the restore:

~~~bash
docker compose stop app
gunzip -c backups/agent-YYYYMMDD-HHMMSS.db.gz | docker compose run --rm -T --no-deps --entrypoint sh app \
  -c 'cat > /data/agent.db && rm -f /data/agent.db-wal /data/agent.db-shm'
docker compose start app
~~~

I added messages after a backup, restored it, and the newer ones were gone, as they should be. Do this once now, not during an outage. Also copy backups off the box (rclone or restic to object storage). Same disk, same fate. And keep a copy of `.env` in your password manager. It's not in the backup on purpose.

## 8. Updates

**The OS:**

~~~bash
sudo apt-get install -y unattended-upgrades
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' | sudo tee /etc/apt/apt.conf.d/20auto-upgrades
~~~

Security patches install themselves. Kernel updates still need a reboot, so check `/var/run/reboot-required` now and then.

**The containers:** I don't auto-update ones that hold API keys. Pinned tags mean nothing changes until I say so:

~~~bash
git pull
docker compose build --pull
docker compose pull
docker compose up -d
docker image prune -f
~~~

Read the release notes when you bump a pinned tag. My data survived this in testing, because it lives in a named volume.

## What this is not

It's one VPS, so one point of failure. There's no high availability, no monitoring and no log shipping here. For a personal agent or a small team's tool, that's a fair trade. When it stops being fair, you'll know, and the same pinned-images-and-backups habits carry over to something bigger. Add an uptime check (even a free external one hitting `/healthz`) so you hear about outages before your users do.

## Checklist

- [ ] `sshd -T` shows root login and passwords off
- [ ] `ufw status` shows only what you intended
- [ ] `docker compose ps` shows only Caddy publishing ports
- [ ] `.env` is mode 600 and not in git
- [ ] one backup restored, one copy off the box
- [ ] unattended upgrades on

If your agent is only for you, there's an even smaller option: skip the public internet and put it behind a private network such as WireGuard or Tailscale. Fewer doors, fewer problems.

## About the author

I'm Nelson Leiva. I've run Linux servers since 2007, I tinker with homelabs, and I build Aegisline, a done-for-you WhatsApp AI agent and shared team inbox for any business ([aegisline.net](https://aegisline.net)). Find me on [LinkedIn](https://www.linkedin.com/in/nelsonleiva8/). Issues and PRs welcome. MIT licensed.
