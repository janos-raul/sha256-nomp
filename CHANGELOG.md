# Changelog

All notable changes to SHA256-NOMP, newest first. Each release names the [stratum-pool](https://github.com/janos-raul/node-stratum-pool) version it needs (`package.json` pins it by tag).

## [Unreleased]

### Added

- **Home page: "Rental ready" line** in the welcome card: the pool works with MiningRigRentals and NiceHash. The "Rent Hashpower" card on Getting Started links to both.

### Changed

- **Home page: the built-in hexagon logo is animated** (CSS only, no script). It stays still for visitors who turned off animations in their system, and a custom `heroLogo`/`logo` is shown as before.
- **Miner page: "Found blocks" shows the blocks of the last 24 hours and the lifetime total** (e.g. `12 in 24h · 512 total`). The old number only counted the listed blocks (at most the latest 50 confirmed ones per coin and type), so it went up and down. The numbers come from the new `/api/miner_blocks?addr=<address>`. A small "Reset" next to them counts from now on instead of the lifetime total, and "Show total" undoes it; it is remembered in that browser only and deletes nothing.
- **Miner page: a worker name used by several machines shows their average difficulty** and the number of connections (`avg 430 K`, `10 connections`). Each connection has its own difficulty, and the column showed the one of the last share, so it jumped from machine to machine. `worker_stats` has the average as `conn.avgDiff`.

### Fixed

- **Bitcoin II (BC2): the example coin config made blocks that the network rejects.** Since block 57,750 BC2 allows only one OP_RETURN output per transaction, and the pool's own message was a second one next to the segwit commitment (`bad-txns-opreturn-count`). `coins/bitcoinii.json` now has `"txMessages": false`, and its explorer links go to the current explorer. **Operators:** if you mine BC2, change it in your own `coins/bitcoinii.json` and restart.
- **A coin node's error no longer stops payments.** Two cases in the payment processor: an unexpected error to `gettransaction` crashed the check, and an error to `listunspent` was never passed on, so the check hung. In both, no further check was scheduled and payouts of that coin stopped until another block was found or the pool was restarted. Now the error is logged, the blocks stay pending and the next check runs as usual. No balances were affected.

## v1.6.9

Requires stratum-pool v1.5.10.

### Added

- **`paymentProcessing.changeMinConf`** (pool config, optional): how many confirmations the wallet's own change needs before it counts as funds for a payout. Until now change waited for the full `minConf` like a block reward, so right after a payout the pool could log `Insufficient funds` and hold back the next payouts although the wallet could pay them. Block rewards still wait for `minConf`. Without the setting nothing changes. The example pool configs set it to 1. **Operators:** add `"changeMinConf": 1` to your own `pool_configs/*.json` (deploys never touch them), but **not for Bitcoin Cash (BCHN)**: see [Payout funds and change](guides/configuration.md#payout-funds-and-change-changeminconf).

### Changed

- **Bitcoin merge-mines VMESH too.** The example `pool_configs/bitcoin.json` adds `auxCoins.vargamesh` to its `standard` group, so solo miners on ports 50212–50217 mine BTC + S256 + VMESH, like Bitcoin Silver. Its merged-mining comment no longer says "BTCS jobs".
- **The admin dashboard shows merge-mined hashrate and miners.** The overview's pool summary and the pool cards showed 0 for a coin that is only merge-mined (S256, VMESH); they now show e.g. `1.61 PH/s merged`, and such a pool no longer counts as idle. Total hashrate and active miners still count each hash once.
- **MiningChamp links** go to the pool's own page.
- **Vardiff in the example pool configs: `targetTime` 20 and `variancePercent` 25 on every port** (were 30-50 and 5-7). More shares per hashrate window and fewer needless difficulty changes: on a live pool the 10-minute hashrate swing of the same miners went from 31-37% to 12-21% (measured over 2.5 hours). Payouts are not affected. **Operators:** change it in your own `pool_configs/*.json` and restart; see [Vardiff and hashrate swings](guides/configuration.md#pool-config).
- **Miner page: idle pool workers are labelled "Idle, shares still pending".** A pool-mode worker stays listed while it has shares in the open round, even after it stopped mining, and showed only 0 H/s. The label appears after an hour without shares and goes away when the worker is back. After 30 days without a pool share the worker is hidden from the table, chart and count until it mines again, with a note and a "Show" link below the table. Display only: its shares stay in the round.

### Fixed

- **Miners on different pool threads could get the same work** (stratum-pool v1.5.9). After some restarts two threads handed out the same extranonce1, so rigs were paired up on partly identical work. v1.5.9 also refuses repeated shares that were credited again, and stops rigs with the same worker name and firmware from replacing each other's version-rolling settings.
- **Miner page: the workers table showed only "…" after a worker joined or left.** The live update rebuilt the table but did not fill in the values until the next update. They are now filled in right away.
- **Miner page: a worker that left stayed in the hashrate chart** and counted in the average at the top until its history ran out. The chart now shows only the workers in the table; a worker that comes back gets its line back, history included.
- **Taproot addresses are accepted on every segwit coin.** The coin files had `addressValidation.maxLength` 46, which refused taproot (`…1p…`) and P2WSH usernames at login: they are 62 characters with a 2-letter prefix and 63 with a 3-letter one. Taproot is active on all of these coins. `maxLength` is now 62 for Bitcoin, Bitcoin Silver, SHA256COIN and Bitcoin II, and 63 for Mytherra and Bitcoin Gold. **Operators:** set it in your own `coins/*.json` (deploys never touch `coins/`).
- **ASICBoost: miners that ask for the full version mask** could have shares refused, because the pool offered bit 29 but did not accept it (stratum-pool v1.5.10). The example coin files now have `versionMask` `0x1fffe000`; an old `0x3fffe000` is cut down to it, so existing files need no change.

### Removed

- **`mining.multi_version`** (stratum-pool v1.5.10): it refused most of the shares sent with it. ASICBoost through `mining.configure` is unchanged.
- Settings that had no effect, from the example configs and guides: `asicboost`, `enforcePoolVersionMask`, `asicboostMinDifficulty`, `asicboostMaxClients` and `multiVersion`. You can delete them from your own files. The admin page no longer shows ASICBoost as enabled or disabled: it is always on.

## v1.6.8

Requires stratum-pool v1.5.8 (unchanged).

### Changed

- **Every coin has a 10M start-diff port (x7)** after the 1M one: Bitcoin 50217, Bitcoin Silver 50227, Mytherra 50237, Bitcoin II 50247, SHA256COIN 50277, Bitcoin Gold 50297 (vardiff 1M to 9G, target 50 s, retarget 320 s, variance 7%), merged like the coin's other ports. Bitcoin Silver 50227 was the ESF merged-mining port; it is now in the `standard` group (BTCS + S256 + VMESH).
- **`/api/stats` counts merge-mining in an aux coin's `hashrate`.** Trackers such as miningpoolstats read only `hashrate`, `workerCount` and `minerCount`, so a coin that is only merge-mined (S256, VMESH) showed 0 there while miners were working on it. An aux coin's `hashrate`, `workerCount` and `minerCount` now include its merged hashrate, workers and miners, the way large multi-coin pools report merged coins. The direct part stays in the new `directHashrate`, `directHashrateString`, `directWorkerCount` and `directMinerCount` fields, and `mergedHashrate` is unchanged. Only this API response changes: the `global` and `algos` totals, the website, `/api/live_stats` and `/api/pool_stats` still count each hash once.
- **Merged-mining fields in `/api/stats` follow the large multi-coin pools.** A coin that is only merge-mined (VMESH, no ports of its own) now has `"status": "merged"`, and its `merged` lists the parent coins mining it (it was `null`). A coin with its own ports that is also merge-mined (S256) keeps the coins it merge-mines itself in `merged` and lists its parents in the new `merged_into` field. A coin with no merged mining at all sends `"merged": "[]"` (was missing). All in the same `[{algorithm:sha256,symbol:btcs,name:bitcoinsilver}]` string shape.

### Removed

- **ElevenSeventyFive (ESF).** ESF is moving its proof of work from SHA-256 to BLAKE2b, and this pool is for SHA-256 coins only. Removed `coins/elevenseventyfive.json`, `pool_configs/elevenseventyfive.json`, the ESF aux coin and its `esf` group from the example Bitcoin Silver config, and the ESF parts of the README and guides. Merged mining of coins with `byteOrder: "reversed"` / `slotRule: "modulo"` (what ESF used) is still supported. **Operators:** remove `elevenseventyfive` from each parent's `mergedMining.auxCoins` and `groups`, take ESF's ports out of use, and disable its pool config before restarting; the portal refuses to start while a parent still lists an aux coin with no pool config. Its Redis data can stay.

## v1.6.7

Requires stratum-pool v1.5.8.

### Fixed

- **Pool forks grew to over 1 GB each and pushed the server into swap.** The JS heap of a stratum fork stays small (~35 MB), so V8 rarely runs a memory-reducing GC, and freed heap pages pile up outside the heap: on the live pool one fork reached ~1.1 GB RSS in 11 h with no miners connected. The master now starts every fork with `--expose-gc` (`cluster.setupPrimary`), and each fork runs a "last-resort" GC every 10 minutes (V8's collect-all-available-garbage; a plain `gc()` does not release those pages). It takes a few ms on a small heap, and a run that frees 64 MB or more is logged. stratum-pool v1.5.8 removes most of the churn behind it by reusing daemon RPC connections

## v1.6.6

Requires stratum-pool v1.5.7.

### Added

- Pool trackers: KissMyHash joins the footer "Listed on" row (badge in `website/static/trackers/`) and the "Tracked on" links on the home welcome card

### Changed

- Footer: the tracker badges have their own row, above "Powered by", "Hosted in" and the links
- Dependencies: express-rate-limit 8.7.5, helmet 8.3.1, redis 6.4.0
- Rate limiters use `limit` instead of the deprecated `max` (same values: 1000 per 15 min, API 30 per minute, admin 50 per 5 min)

### Security

- `npm audit` is clean again: an `overrides` entry moves archiver's readdir-glob to 4.0.0, which depends on a fixed minimatch (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). readdir-glob 4.0.0 only raises minimatch and the minimum Node version; the pool uses `archive.file()`, not glob

## v1.6.5

Requires stratum-pool v1.5.7.

### Added

- Pool trackers: a "Listed on" row in the footer with the MiningPoolStats and MiningChamp logos (`website/static/trackers/`), and a "Tracked on" line with text links on the home welcome card
- Home welcome card: "Pool stats" and "Payments" buttons next to "Miner stats"

### Changed

- Footer: "Powered by" now sits under "Hosted in"

### Fixed

- A Redis restart (e.g. an apt upgrade of redis-server) froze payments, block confirmations and the network height/stats for every coin until the pool was restarted. The payment processor's Redis client had no `error` listener, so node-redis threw "Socket closed unexpectedly" from its socket handler and never reconnected; later commands hung silently. `redisCompat` now always attaches a baseline error listener, so every client reconnects on its own

## v1.6.4

Requires stratum-pool v1.5.7.

### Added

- `/api/stats` lists the stratum ports per pool: `stratum.host` (the configured `stratumHost`) and `stratum.ports[]` with `port`, `difficulty` (start difficulty), `varDiff` (`minDiff`/`maxDiff`, or `null` for a fixed port), `tls`, `soloMining` and `mergedWith` (aux coin symbols merge-mined on that port). Only fields the Getting Started page already shows; no daemon, address or credential data

### Changed

- `package-lock.json` is tracked again, so installs are reproducible: use `npm ci` (README updated)

## v1.6.3

Requires stratum-pool v1.5.7.

### Fixed

- Miners that log in with the CashAddr prefix in front of the address (`bitcoincashii:q….worker`, `bitcoincash:q….worker`) were refused because `:` is not allowed in a username. stratum-pool v1.5.7 drops the prefix, so both forms are the same miner (stats and payouts use the short `q…` form)

### Changed

- The Getting Started page explains that the prefix is optional, and its login generator strips a pasted prefix

## v1.6.2

Requires stratum-pool v1.5.6.

### Fixed

- A merge-mining solo worker showed the "no VMESH address" badge (and the missing-address banner) even with `vmesh=<address>` in its password. stratum-pool v1.5.6 left the miner's aux addresses out of solo shares that are not a block, so the share processor saw none. The aux blocks themselves were always paid to the right address

## v1.6.1

Requires stratum-pool v1.5.5 (unchanged).

### Added

- The miner page warns a solo miner who merge-mines without a payout address for an aux coin (VMESH, ESF, ...): a "no VMESH address" badge on the worker row and a banner saying the pool keeps those aux blocks, with the exact password to add (`m=solo,vmesh=<VMESH address>`, from the coin's `addressParam`). Works for any aux coin in the pool config. The share processor records the missing coins as a 5th field of the `hashrate:solo` entries; the API exposes it as `mergedMissing` on solo workers

## v1.6.0

Requires stratum-pool v1.5.5 (unchanged).

### Changed

- S256 merged mining is live: S256 passed its AuxPoW hard fork at block 17,500. The guides and README say so, and say that the S256 node must run S256 Core v3.0.1 or later. Live pools add S256 to their parent pool configs by hand ([Upgrading](guides/upgrading.md#from-15x-to-160-s256-merged-mining-live)); this release ships no config changes
- The merged-mining guide no longer says that every example config except `sha256coin.json` merge-mines S256: the BTC, BTCS, BTG, BC2 and Mytherra examples do

## v1.5.9

Requires stratum-pool v1.5.5 (unchanged).

### Fixed

- "Luck" (the expected time to find a block at the current hashrate, `luckDays`/`luckHours`/`luckMinute` in the API) is now network difficulty x 2^32 / hashrate. It was network hashrate / hashrate x the coin's `blockTime`, which rests on the daemon's hashrate estimate: on a chain whose blocks come much slower than its target it read far too short (S256: 11 minutes shown, 4.2 hours real). The old formula remains the fallback when a daemon reports no difficulty

### Changed

- The Luck labels on Pool Stats, Miner Stats and the miner page explain the value in a tooltip

## v1.5.8

Requires stratum-pool v1.5.5 (unchanged).

### Fixed

- A worker that mines solo and pool under the same name (e.g. a rig that reconnects without `m=solo`) had its shares counted in the mode of whichever connection logged in last on that thread: solo or pool now comes from each share's own connection
- The miner page showed only one row for such a name, and one chart line holding both modes' hashrate. The solo side is now its own row (Solo badge) and chart line; `/api/worker_stats` keys it `<address>.<worker>|solo` when the name is also used in pool mode. Each row's average hashrate counts only its own chart line

## v1.5.7

Requires stratum-pool v1.5.5.

### Added

- Miner page worker table shows **Shares A / S / R** (accepted / stale / rejected since the worker connected; percentages in the tooltip) and **Ping** (the network round trip of the worker's connection, measured by the kernel with `ss -ti`, so miners need no ping support). Only the miner's own `/api/worker_stats` has these (`conn` per worker); `/api/stats` doesn't

### Changed

- `/api/worker_stats` returns copies of the worker objects instead of adding the miner's balances to the shared stats

### Fixed

- Merged miners kept hashing on an old aux tip for up to `auxPollInterval` (5 s) after the aux chain moved, and aux blocks found then were orphaned ("inconclusive"). An aux coin's `blocknotify` now makes every parent pool that merge-mines it fetch new aux work at once

## v1.5.6

Requires stratum-pool v1.5.4 (unchanged).

### Changed

- The hashrate history is serialized once per stats update instead of on every request, and the website no longer renders full pages nobody reads on each update

### Fixed

- "Too many requests" while browsing. Every page click loaded the blocks and hashrate history two or three times, so a few clicks hit the 30/min API limit
- Charts appeared about a second late. Response compression was set up after the routes and never ran; the hashrate history (`/api/pool_stats`, ~1.5 MB of JSON) now goes out gzip/brotli compressed (~20 KB), and so does the live stats stream (~4x smaller)

## v1.5.5

Requires stratum-pool v1.5.4.

### Changed

- Leaner logs, about 80% less in `all.log`. Each pool message is written once instead of twice (stratum-pool v1.5.4), and lines every cluster thread repeats (job rebroadcasts, new aux blocks, block notifications) come from the first thread only. Per-cycle stats and template lines are gone, active miner counts are logged when they change, and immature blocks are no longer re-listed every payment cycle (the cycle summary counts them; each block is detailed once when it matures). Warnings, errors, blocks and payments are unchanged, and the category logs stay complete

### Notes

- Under systemd, `"logToConsole": false` in `config.json` keeps the pool's output out of the journal (it duplicates `logs/all.log`); crashes still reach the journal. For coin daemons, `printtoconsole=0` in their conf does the same for `debug.log`

## v1.5.4

Requires stratum-pool v1.5.3.

### Added

- Block effort. Every found block records its winning share difficulty, the network difficulty, the pool effort (work by all miners, pool and solo, since the pool's previous block, against the network difficulty) and the finder's own effort (a solo worker's round, or the shared round for pool blocks). Merge-mined blocks record the two difficulties only
- Pool Stats: Effort row (current effort and the average of the last 10 blocks), an effort-per-block bar chart with a 100% line, and Share / Net diff and Effort columns in the blocks table. Home pool cards show the effort too; the miner page shows each worker's current effort and the effort of each block it found
- ESF explorer links (1175explorer.com); Bitcoin Cash II in the price banner

### Changed

- Home page: the latest blocks list sits full width below the hashrate chart, one row per block with type, finder, difficulties, effort and status

### Fixed

- Coin badges show the whole symbol (VMESH, not VMES)
- (stratum-pool v1.5.3) With merged mining, frequent aux updates kept the 50 s job refresh from firing, so blocks carried the previous block's timestamp

## v1.5.3

Requires stratum-pool v1.5.2.

### Added

- `/robots.txt` (pages may be crawled; `/api/`, `/admin`, `/get_page` and the per-address `/workers/` pages may not)

### Fixed

- Pages stopped updating after PC sleep, a Wi-Fi change, a router idle timeout or a sleeping browser tab: the live stats stream could die without an error and the LIVE badge stayed on. The server now sends a heartbeat on every stream every 20s, the page reconnects after 60s of silence (and at once when the tab, network or a sleeping tab comes back), and the badge shows CONNECTING while the stream is silent
- The miner chart bridged missed points with a straight line after such a gap; it now redraws each worker's line from the full history in every update. The home page chart, block feed and ages refresh as soon as the tab is visible again
- Home page Global Pool Stats wrapped onto two lines as the hashrate grew; columns are now sized by their content and "pool / solo" values only break at the slash
- (stratum-pool v1.5.2) Coins whose daemon was not ready at startup (common after a power cut) stayed offline until a manual restart; startup now retries until the daemon is ready

## v1.5.2

Security release for public pools; requires stratum-pool v1.5.1.

### Changed

- Bad client requests (broken JSON, bad URL encoding) log one warning line instead of an error with a stack trace

### Removed

- Dead routes `/stats/shares` and `/payout/<address>`

### Security

- `/api/worker_stats` and `/workers/<address>` only look up full addresses (20–100 letters and digits). A glob such as `addr=*` used to return the summed balances of every miner
- The miner page is rendered per request; it no longer puts the visitor's address and balances into the shared stats served by `/api/stats` and the live stream
- At most 10 live-stats streams per IP and 500 in total
- The CLI listener (`cliPort`) binds to 127.0.0.1 only
- Stratum (stratum-pool v1.5.1): at most 10 `mining.authorize` per connection; a non-string password no longer throws; a blocknotify during pool startup no longer throws
- Admin login checks the password type before bcrypt and compares session tokens in constant time

## v1.5.1

### Added

- Coin display names — coin files take an optional `displayName` (e.g. "Bitcoin Silver"), shown on the website and in the API instead of the capitalized pool name
- Links in the pool message are clickable; prices in the price bar link to the coin's CoinGecko page

### Changed

- The ElevenSeventyFive pool ID is now `elevenseventyfive` (`coins/` and `pool_configs/elevenseventyfive.json`, aux coin key in the parent configs). Running pools move their Redis data with `scripts/rename-coin-redis.js`, see [Upgrading](guides/upgrading.md)

### Fixed

- With many coins the coin tabs (Pool Stats, Miner Stats) stay on one row that scrolls sideways; network and block values no longer wrap; chart y-axis labels are no longer cut off; the home page block feed no longer stretches the hashrate chart

## v1.5.0

### Added

- Merged mining (Namecoin-style AuxPoW) for solo miners — aux coins are defined once in `mergedMining.auxCoins`, grouped in `mergedMining.groups`, and enabled per port with `auxGroup`. Solo miners add one payout address per aux coin to the password (`m=solo,s256=<address>`), checked with that coin's daemon at login. Each aux coin's own pool config pays the finder, minus its solo fee. Pool-mode miners keep plain jobs. See [Merged Mining](guides/merged-mining.md)
- Several Namecoin-standard aux coins in one merged-mining tree; ESF-style coins (reversed byte order, modulo slot, `getauxblock`) in their own group
- Redesigned website — dark by default with a light mode toggle, a scrolling network bar with height/difficulty/hashrate/last block per coin, and a live status indicator. The home page adds global stats, per-coin pool cards (fees, ports, merged coins), a hashrate chart and a latest-blocks feed; Getting Started builds the miner settings (URL, username, password with merged-mining addresses) for the chosen coin and port. Pool name, tagline, logos and price-ticker coins come from `website.branding` in `config.json`. Pool Stats and Miner Stats show one tab per coin, with paginated blocks and miners, confirmation progress, and badges for merged mining. Each miner page lists the miner's workers and the blocks they found.
- The price bar reads the CoinGecko API directly (no third-party script on the site); the CDN libraries load with subresource integrity, and the Content Security Policy blocks inline event handlers
- VargaMesh (VMESH) as a merged-mined aux coin, through the new `getblocktemplate` aux mode for nodes without aux-block RPCs
- Merge-mined coins show the hashrate merging them ("merged hashrate", miners listed "via BTCS") on Pool Stats, Miner Stats and the home page; it is kept apart from their own hashrate so global totals do not count the same hashes twice
- Pool Stats and Miner Stats have one tab per coin; the miner page lists workers as rows and the miner's found blocks on every coin (merge-mined ones included), with confirmation progress; long lists are paginated
- `/api/stats` also carries `merged` in the shape other pools publish for listing sites (`"[{algorithm:sha256,symbol:vmesh,name:vargamesh}]"`), next to `merged_with`
- Getting Started explains merged-only coins (no ports of their own, e.g. VMESH) and sets up a parent port for them
- `website.branding.ogImageAlt`, plus `og:site_name` and image alt tags for link previews
- Daemon entries accept `"wallet": "<name>"` (RPCs go to `/wallet/<name>`), for daemons with several wallets loaded
- `/api/stats` shows merged mining per coin (`merged_with`, `merge_mined_by`, `mergedMining`)

### Changed

- Stratum usernames may only contain letters, digits, `.`, `_` and `-` (`address.worker`); others are refused at login, so a worker name can never carry markup into the website, API or logs
- `website.adminCenter.enabled` is `false` in the shipped configs; enable it after setting `passwordHash`
- A payment cycle starts within about a minute of a found block, so immature balances show it at once (before: up to `paymentInterval`); the regular schedule continues
- When an aux chain finds a block, merged jobs go out with `clean_jobs=true` so miners drop work that can no longer win it; stale aux work is no longer submitted; ESF work is refreshed on a new tip or once a minute instead of on every poll
- Block confirmation counts are updated by each coin's payment processor every `confirmationsInterval` seconds (default 120) for every coin, including aux coins; the standalone `libs/blockConfirmations.js` (hard-coded daemons, S256/BTGS missing) is removed
- Dependencies (no known vulnerabilities); Node.js 24 required — redis 3 → 6 (through `libs/redisCompat.js`, which keeps the v3 callback API and replies), express 4 → 5, archiver 7 → 8, dateformat 4 → 5; unused axios and nonce removed

### Removed

- The old client-side mining key page (`/key.html`, `mining_key`), which was never served, and unused files (`libs/workerapi.js`, old stats scripts and stylesheets)

### Fixed

- A TLS (`stratum+ssl`) or HTTP connection to a plain stratum port no longer gets the IP banned — rental services such as MiningRigRentals try TLS first and were locked out for 10 minutes
- Fee recipients (`rewardRecipients`) now take their output script from the daemon: bech32 fee addresses were skipped and P2SH fee addresses got a wrong (unspendable) script
- Coinbase timestamps from 2038-01-19 would have crashed job creation; non-ASCII `blockIdentifier`s got a wrong length; mining-key payout addresses had a double checksum
- A bare `solo` or `solo=true` password now selects solo mining in the stratum layer too, matching the payout side
- The connection count in the 5-minute stats never went down; regtest was reported as "Mainnet" at startup
- Finding a solo block reset the round shares and best share of every solo miner, not only the finder; solo hashrate samples were never trimmed from Redis
- The client IP could be faked with an `X-Forwarded-For` header to get around the API rate limit, bans and the admin login lockout; proxy headers are now trusted only from the same machine (a reverse proxy such as nginx)
- A failing `getbalance` at startup (e.g. error -19, several wallets loaded) silently left a coin's payment processing off; it is now logged
- Admin Center pool management failed to load ("value.toFixed is not a function") when a coin reported its difficulty as text

## v1.4.7

### Added

- Optional miner-configurable variable difficulty (`tt=`/`rt=`/`vp=` password params) — lets experienced miners tune their own retarget timing within operator-defined bounds, per port, off by default

### Changed

- Getting Started page documents the new tuning parameters, with a clear "most miners don't need this" framing for casual users

## v1.4.6

### Added

- Security module bans (rate limiting, malformed messages, flood detection) now actually block reconnection attempts, instead of being logged without being enforced
- Worker cards on the website now show Last Share (time + actual difficulty) and Best Share (highest difficulty this round)
- Log archives are compacted into one monthly archive instead of being deleted after 30 days

### Changed

- Graceful shutdown handling — `systemctl restart` no longer races with worker auto-respawn logic

### Fixed

- Coinbase transaction framing bug that corrupted the block's merkle root when `txMessages` was enabled — pool signature is now embedded as a standards-compliant OP_RETURN output instead of invalid trailing bytes
- `blockIdentifier` was written to shared global state, leaking one coin's identifier into every other coin's mined blocks when running multiple coins in the same process — now threaded per-coin end to end, with a byte-length safety cap
- `md=` (minimum difficulty) password parameter now correctly floors the miner's assigned difficulty instead of being silently ignored
- Immature balance display showed raw satoshis instead of coins due to a missing unit conversion in the payment processor

## v1.4.5

### Added

- Added `mining.multi_version` stratum extension for overt AsicBoost
- Admin Center with secure bcrypt password hashing

### Changed

- Enhanced stratum protocol handling

## v1.4.4

### Changed

- Security enhancements

### Fixed

- Memory optimization

## v1.4.3

### Changed

- Added Whatsminer support

## v1.4.2

### Changed

- Updated package.json dependencies

### Fixed

- Logging and added log rotation, log archive

## v1.4.1

### Changed

- Solo mining fees now correctly compensate for coinbase rewardRecipients
- Consistent fee handling for both 'generate' and 'immature' blocks
- Payment processor efficiency improvements

### Fixed

- Double fee deduction bug in solo mining payment processing
