Your AI agent has an API key, internet access and a disk. Would you leave that open on a VPS?

I've been running Linux servers since 2007, and when I see people spin up agents on a $5 box with the default settings, I get nervous. So I wrote down the boring setup I'd use myself, and put everything in a repo you can clone.

What's in it:

- Docker Compose with the app on an internal network only. Just the front door is public.
- A non-root user and key-only SSH (plus the config-file naming trap that quietly keeps password logins on)
- ufw, and why it does NOT protect your Docker ports on its own
- Automatic HTTPS with Caddy, or a Cloudflare Tunnel with no open ports
- Secrets in one chmod 600 env file, never in git
- Pinned images, nightly SQLite backups, and the restore command, because a backup you haven't restored is a hope

I tested it on a fresh Ubuntu 24.04 system container: auth checks, the HTTPS redirect, backups, a restore and a cron run. Real Let's Encrypt, ufw enforcement and a live tunnel I only syntax-checked, and the README says so.

It's a short read, and the example app is about 100 lines, so you can swap in your own agent.

Repo: https://github.com/Nels28/self-hosting-ai-agent-vps

If you self-host agents, what's the first thing you lock down? I'd love to hear what I missed.

#selfhosting #linux #docker #devops #aiagents
