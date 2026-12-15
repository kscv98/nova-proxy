# Deploying Nova Proxy to a VPS

The finished setup looks like this:

```
 visitor ──HTTPS──▶ nginx (:443) ──HTTP──▶ node server.js (127.0.0.1:8080) ──Wisp/TCP──▶ internet
                    TLS, WebSocket          run by systemd as user "nova",
                    upgrade, timeouts       sandboxed, restarted on crash
```

Commands below starting with `PS>` run on **your Windows PC**. Everything
else runs **on the VPS** over SSH.

---

## 0. Before you buy anything

**You need a domain name.** Browsers only allow service workers on HTTPS
pages (or `localhost`), and Scramjet can't work without its service worker.
A bare `http://1.2.3.4` will show the terms screen and then fail. Any cheap
domain works (~$1–10 a year), or a free subdomain from a dynamic-DNS service.

**Read the provider's acceptable-use policy.** Search it for "proxy". If
public proxies are banned, pick another provider *before* you pay.

## 1. Make an SSH key (once per PC)

An SSH key is a key pair: the private half stays on your PC, and the public
half goes on servers. Logging in proves you hold the private half without
ever sending a password.

```powershell
PS> ssh-keygen -t ed25519 -C "nova-vps"
PS> Get-Content $HOME\.ssh\id_ed25519.pub
```

Press Enter to accept the default path. A passphrase is recommended. Copy the
line that `Get-Content` prints: that's your **public** key.

## 2. Create the VPS

- **OS:** the latest Ubuntu LTS (24.04 or 26.04).
- **Size:** the smallest shared plan is plenty (1–2 vCPU, 1–4 GB RAM).
- **SSH key:** paste the public key from step 1 into the creation form.
- **Location:** near you and your users.

Note the server's IPv4 address (and IPv6, if it has one).

## 3. Point the domain at it

At your domain registrar, add DNS records:

| Type | Name | Value |
| --- | --- | --- |
| `A` | `@` (or a subdomain such as `nova`) | the VPS IPv4 |
| `AAAA` | same | the VPS IPv6 (skip if there isn't one) |

DNS can take a few minutes to update. Check with `PS> nslookup YOUR_DOMAIN`.

## 4. First login and hardening

```powershell
PS> ssh root@YOUR_SERVER_IP
```

Update everything, then create your own admin user (replace `kscv`):

```bash
apt update && apt upgrade -y
adduser kscv                      # choose a password: it's used for sudo, not for SSH
usermod -aG sudo kscv
mkdir -p /home/kscv/.ssh
cp ~/.ssh/authorized_keys /home/kscv/.ssh/
chown -R kscv:kscv /home/kscv/.ssh
chmod 700 /home/kscv/.ssh && chmod 600 /home/kscv/.ssh/authorized_keys
```

**In a second PowerShell window**, check that the new user can log in
*before* you lock root out:

```powershell
PS> ssh kscv@YOUR_SERVER_IP
```

If that works, turn off root login and passwords for SSH. The file is named
`00-` on purpose: sshd uses the *first* value it reads, and some images ship
a `50-cloud-init.conf` that turns passwords back on.

```bash
sudo tee /etc/ssh/sshd_config.d/00-hardening.conf >/dev/null <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
EOF
sudo sshd -t && sudo systemctl restart ssh
```

Firewall: allow only SSH and web traffic. Port 8080 stays closed, because
Node is only reachable through nginx.

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'   # might not exist until nginx is installed; if so, run it after step 5
sudo ufw enable
```

From now on, log in as `kscv`, never as root.

## 5. Install Node, git, nginx and certbot

```bash
sudo apt install -y git nginx certbot python3-certbot-nginx curl
curl -fsSL https://deb.nodesource.com/setup_lts.x -o /tmp/nodesource.sh
less /tmp/nodesource.sh          # read what you're about to run as root, then press q
sudo bash /tmp/nodesource.sh
sudo apt install -y nodejs
node -v                          # should print v22 or newer
sudo ufw allow 'Nginx Full'      # if it didn't work in step 4
```

## 6. App user, deploy key, and clone

The app runs as a dedicated user, `nova`, that can't log in and can't use
sudo. If the proxy were ever compromised, the attacker would get a powerless
account rather than your admin user.

```bash
sudo useradd --system --create-home --home-dir /var/lib/nova --shell /usr/sbin/nologin nova
sudo mkdir -p /opt/nova-proxy && sudo chown nova:nova /opt/nova-proxy
```

The repo is private, so the server needs permission to read it. A **deploy
key** is an SSH key that only works for this one repo, and is read-only.

```bash
sudo -u nova mkdir -p /var/lib/nova/.ssh
sudo -u nova ssh-keygen -t ed25519 -N "" -C "nova-vps-deploy" -f /var/lib/nova/.ssh/id_ed25519
sudo cat /var/lib/nova/.ssh/id_ed25519.pub
```

Add that public key on GitHub: **repo → Settings → Deploy keys → Add deploy
key**. Leave "Allow write access" **unticked**. Then clone:

```bash
sudo -u nova git clone git@github.com:kscv98/nova-proxy.git /opt/nova-proxy
```

The first connection asks you to confirm GitHub's host key. Compare the
fingerprint against GitHub's published list (search "GitHub SSH key
fingerprints") before you type `yes`.

```bash
cd /opt/nova-proxy
sudo -u nova npm ci --omit=dev
```

`npm ci` installs the exact versions in `package-lock.json`, so the server
runs what you tested.

Now set the access codes. Create the settings file, fill in `ACCESS_CODES` and
`SESSION_SECRET` (the file explains both), and make it readable only by `nova`:

```bash
sudo -u nova cp .env.example .env
sudo chmod 600 .env
sudo nano .env
```

After changing `.env` later, run `sudo systemctl restart nova-proxy`.

## 7. Start the app with systemd

```bash
sudo cp /opt/nova-proxy/deploy/nova-proxy.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nova-proxy
systemctl status nova-proxy      # should say "active (running)"
curl -I http://127.0.0.1:8080/   # should say "HTTP/1.1 200 OK"
```

Logs: `journalctl -u nova-proxy -f` (Ctrl+C to stop).

## 8. nginx and HTTPS

```bash
sudo cp /opt/nova-proxy/deploy/nginx-nova-proxy.conf /etc/nginx/sites-available/nova-proxy
sudo sed -i 's/YOUR_DOMAIN/your.domain.here/' /etc/nginx/sites-available/nova-proxy
sudo ln -s /etc/nginx/sites-available/nova-proxy /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

Get a free certificate from Let's Encrypt. certbot proves you control the
domain, installs the certificate, adds the HTTPS block to the nginx config,
and sets up automatic renewal:

```bash
sudo certbot --nginx -d your.domain.here --redirect
sudo certbot renew --dry-run     # checks that auto-renewal will work
```

## 9. Test it

Open `https://your.domain.here` in Chrome. You should see the terms screen,
then the home page with no error under the search box, and `example.com`
should load.

## Updating after a `git push`

```bash
sudo bash /opt/nova-proxy/deploy/update.sh
```

It pulls `main`, reinstalls dependencies from the lockfile, and restarts the
service.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| "Failed to register a ServiceWorker" | The page isn't on HTTPS. Check step 8. |
| Console: `WebSocket connection to 'wss://…/wisp/' failed` | nginx isn't forwarding the upgrade: check the `map` and `Upgrade`/`Connection` lines, then `sudo nginx -t`. |
| 502 Bad Gateway | Node isn't running: `systemctl status nova-proxy` and `journalctl -u nova-proxy -n 50`. |
| Sites load, then stall after a minute idle | `proxy_read_timeout` is missing or too short. |
| certbot fails | DNS doesn't point at this server yet, or port 80 is blocked (`sudo ufw status`). |
