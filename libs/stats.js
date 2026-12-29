var redis = require("./redisCompat.js"); // node-redis 6 with the v3 callback API
var async = require("async");

var algos = require("stratum-pool/lib/algoProperties.js");

// redis callback Ready check failed bypass trick
function rediscreateClient(port, host, pass) {
  var client = redis.createClient({
    host: host,
    port: port,
    password: pass,
  });
  return client;
}

/**
 * Sort object properties (only own properties will be sorted).
 * @param {object} obj object to sort properties
 * @param {string|int} sortedBy 1 - sort object properties by specific value.
 * @param {bool} isNumericSort true - sort object properties as numeric value, false - sort as string value.
 * @param {bool} reverse false - reverse sorting.
 * @returns {Array} array of items in [[key,value],[key,value],...] format.
 */
function sortProperties(obj, sortedBy, isNumericSort, reverse) {
  sortedBy = sortedBy || 1; // by default first key
  isNumericSort = isNumericSort || false; // by default text sort
  reverse = reverse || false; // by default no reverse

  var reversed = reverse ? -1 : 1;

  var sortable = [];
  for (var key in obj) {
    if (obj.hasOwnProperty(key)) {
      sortable.push([key, obj[key]]);
    }
  }
  if (isNumericSort)
    sortable.sort(function (a, b) {
      return reversed * (a[1][sortedBy] - b[1][sortedBy]);
    });
  else
    sortable.sort(function (a, b) {
      var x = a[1][sortedBy].toLowerCase(),
        y = b[1][sortedBy].toLowerCase();
      return x < y ? reversed * -1 : x > y ? reversed : 0;
    });
  return sortable; // array in format [ [ key1, val1 ], [ key2, val2 ], ... ]
}

module.exports = function (logger, portalConfig, poolConfigs) {
  /*
  Merged mining as the API shows it, from the pool configs:
  - a parent coin lists the aux coins its ports actually merge-mine
    (merged mining enabled, coin in a group used by an auxGroup port);
  - an aux coin lists the parent coins merge-mining it.
  merged_with mirrors the YIIMP-style field merged-mining pools expose
  ({"merged_with": "S256,VMESH"}, or "0" when none), which pool listing
  sites read; merged is the other common shape
  ("[{algorithm:sha256,symbol:vmesh,name:vargamesh}]", a string);
  mergedMining is the structured form.
  */
  var mergedMiningInfo = (function () {
    var info = {};
    var symbolOf = function (name, auxCfg) {
      var c = poolConfigs[name] && poolConfigs[name].coin;
      return ((auxCfg && auxCfg.symbol) || (c && c.symbol) || name).toUpperCase();
    };
    Object.keys(poolConfigs).forEach(function (name) {
      info[name] = { auxCoins: [], parents: [], parentNames: [] };
    });
    Object.keys(poolConfigs).forEach(function (parent) {
      var mm = poolConfigs[parent].mergedMining;
      if (!mm || mm.enabled !== true || !mm.auxCoins || !mm.groups) return;
      var portsByCoin = {};
      Object.keys(poolConfigs[parent].ports || {}).forEach(function (port) {
        var members = mm.groups[poolConfigs[parent].ports[port].auxGroup] || [];
        members.forEach(function (aux) {
          (portsByCoin[aux] = portsByCoin[aux] || []).push(Number(port));
        });
      });
      Object.keys(portsByCoin).forEach(function (aux) {
        var cfg = mm.auxCoins[aux] || {};
        info[parent].auxCoins.push({
          name: aux,
          symbol: symbolOf(aux, cfg),
          chainId: cfg.chainId,
          addressParam: cfg.addressParam,
          ports: portsByCoin[aux],
        });
        var key = aux.toLowerCase();
        if (info[key]) {
          info[key].parents.push(symbolOf(parent));
          info[key].parentNames.push(parent);
        }
      });
    });
    return info;
  })();

  /*
  Stratum ports as the API shows them (only safe fields, same as the Getting
  Started page): port, start difficulty, vardiff range, TLS, solo and the aux
  coins merge-mined on that port.
  */
  function portsStats(coinName) {
    var pc = poolConfigs[coinName] || {};
    var mm = pc.mergedMining && pc.mergedMining.enabled === true ? pc.mergedMining : null;
    var ports = Object.keys(pc.ports || {})
      .map(Number)
      .sort(function (a, b) { return a - b; })
      .map(function (port) {
        var po = pc.ports[port] || {};
        var vd = po.varDiff || null;
        var aux = [];
        if (mm && po.auxGroup && mm.groups && mm.groups[po.auxGroup]) {
          mm.groups[po.auxGroup].forEach(function (name) {
            var cfg = (mm.auxCoins || {})[name] || {};
            var auxPool = poolConfigs[name.toLowerCase()];
            aux.push(
              String(cfg.symbol || (auxPool && auxPool.coin && auxPool.coin.symbol) || name).toUpperCase()
            );
          });
        }
        return {
          port: port,
          difficulty: po.diff,
          varDiff: vd ? { minDiff: vd.minDiff, maxDiff: vd.maxDiff } : null,
          tls: po.tls === true,
          soloMining: po.soloMining === true,
          mergedWith: aux,
        };
      });
    return {
      host: (portalConfig.website && portalConfig.website.stratumHost) || "",
      ports: ports,
    };
  }

  function mergedMiningStats(coinName) {
    var mi = mergedMiningInfo[coinName] || { auxCoins: [], parents: [], parentNames: [] };
    var symbols = mi.auxCoins.map(function (c) {
      return c.symbol;
    });
    // "merged" in the shape other pools publish for listing sites, e.g.
    // "[{algorithm:scrypt,symbol:doge,name:dogecoin}]" - a string, not JSON.
    var coinTag = function (name, symbol) {
      var coin = (poolConfigs[name] && poolConfigs[name].coin) || {};
      return (
        "{algorithm:" + String(coin.algorithm || "sha256").toLowerCase() +
        ",symbol:" + String(symbol || coin.symbol || name).toLowerCase() +
        ",name:" + String(coin.name || name).toLowerCase() + "}"
      );
    };
    var list = function (tags) {
      return "[" + tags.join(",") + "]";
    };
    var children = mi.auxCoins.map(function (c) {
      return coinTag(c.name, c.symbol);
    });
    var parents = mi.parentNames.map(function (name, i) {
      return coinTag(name, mi.parents[i]);
    });
    // Large multi-coin pools mark a coin they only merge-mine with
    // status "merged" and list its parent coins in "merged"; a parent
    // lists its aux coins there, a coin with neither "[]". A coin with
    // its own ports that is also merge-mined (S256) keeps its aux coins
    // in "merged" and lists its parents in merged_into.
    var auxOnly =
      parents.length > 0 &&
      children.length === 0 &&
      Object.keys((poolConfigs[coinName] && poolConfigs[coinName].ports) || {}).length === 0;
    return {
      merged: list(children.length ? children : auxOnly ? parents : []),
      merged_into: parents.length ? list(parents) : undefined,
      status: auxOnly ? "merged" : undefined,
      merged_with: { merged_with: symbols.length ? symbols.join(",") : "0" },
      merge_mined_by: mi.parents,
      mergedMining: {
        enabled: mi.auxCoins.length > 0,
        soloOnly: true,
        coins: mi.auxCoins.map(function (c) {
          return Object.assign({}, c, {
            password: "m=solo," + c.addressParam + "=<" + c.symbol + " address>",
          });
        }),
      },
    };
  }

  var _this = this;

  var logSystem = "Stats";
  logger.info(logSystem, "Init", "Initializing stats module...");

  var redisClients = [];
  var redisStats;

  this.statHistory = [];
  this.statPoolHistory = [];

  this.stats = {};

  // coin -> "p|<worker>" / "s|<worker>" (pool / solo) -> live connection
  // stats of that worker (workerConns.js): shares since connect and ping.
  // Kept out of this.stats, which /api/stats publishes for every worker;
  // only the miner's own worker_stats shows them.
  var workerConns = {};
  this.getWorkerConn = function (coin, worker, isSolo) {
    return (workerConns[coin] || {})[(isSolo ? "s|" : "p|") + worker] || null;
  };
  this.statsString = "";

  setupStatsRedis();
  gatherStatHistory();

  setInterval(function () {
    if (_this.stats) {
      var poolCount = Object.keys(_this.stats.pools || {}).length;
      var totalWorkers = _this.stats.global ? _this.stats.global.workers : 0;
      var totalHashrate = _this.stats.global
        ? _this.stats.global.hashrateString
        : "0 H/s";

      logger.info(
        logSystem,
        "Summary",
        "Stats: " +
          poolCount +
          " pools, " +
          totalWorkers +
          " workers, " +
          "Hashrate: " +
          totalHashrate,
      );
    }
  }, 300000);

  var canDoStats = true;

  Object.keys(poolConfigs).forEach(function (coin) {
    if (!canDoStats) return;

    var poolConfig = poolConfigs[coin];
    var redisConfig = poolConfig.redis;
    logger.debug(logSystem, "Redis", "Setting up Redis client for " + coin);

    for (var i = 0; i < redisClients.length; i++) {
      var client = redisClients[i];
      if (
        client.client.connection_options &&
        client.client.connection_options.port === redisConfig.port &&
        client.client.connection_options.host === redisConfig.host
      ) {
        client.coins.push(coin);
        logger.debug(
          logSystem,
          "Redis",
          "Reusing existing Redis client for " + coin,
        );
        return;
      }
    }
    var newClient = rediscreateClient(
      redisConfig.port,
      redisConfig.host,
      redisConfig.password,
    );
    redisClients.push({
      coins: [coin],
      client: newClient,
    });
    logger.info(
      logSystem,
      "Redis",
      "Created new Redis client for " +
        coin +
        " at " +
        redisConfig.host +
        ":" +
        redisConfig.port,
    );
  });

  function setupStatsRedis() {
    redisStats = redis.createClient({
      host: portalConfig.redis.host,
      port: portalConfig.redis.port,
      password: portalConfig.redis.password,
    });
    redisStats.on("error", function (err) {
      logger.error(logSystem, "Redis", "Stats Redis error: " + err.message);
    });
  }

  this.getBlocks = function (cback) {
    var allBlocks = {};

    async.each(
      Object.keys(_this.stats.pools),
      function (poolName, pcb) {
        var pool = _this.stats.pools[poolName];

        // Get pool pending blocks
        if (pool.poolPending && pool.poolPending.blocks) {
          for (var i = 0; i < pool.poolPending.blocks.length; i++) {
            var blockData = pool.poolPending.blocks[i];
            var blockId = poolName + "-" + blockData.split(":")[2];
            allBlocks[blockId] = {
              pool: poolName,
              type: "pool",
              status: "pending",
              data: blockData,
            };
          }
        }

        // Get pool confirmed blocks
        if (pool.poolConfirmed && pool.poolConfirmed.blocks) {
          for (var i = 0; i < pool.poolConfirmed.blocks.length; i++) {
            var blockData = pool.poolConfirmed.blocks[i];
            var blockId = poolName + "-" + blockData.split(":")[2];
            allBlocks[blockId] = {
              pool: poolName,
              type: "pool",
              status: "confirmed",
              data: blockData,
            };
          }
        }

        // Get solo pending blocks
        if (pool.soloPending && pool.soloPending.blocks) {
          for (var i = 0; i < pool.soloPending.blocks.length; i++) {
            var blockData = pool.soloPending.blocks[i];
            var blockId = poolName + "-solo-" + blockData.split(":")[2];
            allBlocks[blockId] = {
              pool: poolName,
              type: "solo",
              status: "pending",
              data: blockData,
            };
          }
        }

        // Get solo confirmed blocks
        if (pool.soloConfirmed && pool.soloConfirmed.blocks) {
          for (var i = 0; i < pool.soloConfirmed.blocks.length; i++) {
            var blockData = pool.soloConfirmed.blocks[i];
            var blockId = poolName + "-solo-" + blockData.split(":")[2];
            allBlocks[blockId] = {
              pool: poolName,
              type: "solo",
              status: "confirmed",
              data: blockData,
            };
          }
        }

        pcb();
      },
      function (err) {
        markMergedBlocks(allBlocks, function () {
          markBlockEffort(allBlocks, function () {
            cback(allBlocks);
          });
        });
      },
    );
  };

  // Attaches the share diff, network diff and efforts the share processor
  // stored per block hash in <coin>:blockEffort (block.effortInfo). Blocks
  // found before that existed have none.
  function markBlockEffort(allBlocks, done) {
    var hashesByPool = {};
    Object.keys(allBlocks).forEach(function (id) {
      var block = allBlocks[id];
      (hashesByPool[block.pool] = hashesByPool[block.pool] || []).push(block.data.split(":")[0]);
    });
    var pools = Object.keys(hashesByPool);
    if (!pools.length || !redisStats) return done();
    redisStats
      .multi(
        pools.map(function (pool) {
          return ["hmget", pool + ":blockEffort"].concat(hashesByPool[pool]);
        }),
      )
      .exec(function (err, replies) {
        if (err || !replies) return done();
        var byHash = {};
        pools.forEach(function (pool, i) {
          hashesByPool[pool].forEach(function (hash, j) {
            var raw = replies[i] && replies[i][j];
            if (!raw) return;
            try {
              byHash[pool + ":" + hash] = JSON.parse(raw);
            } catch (ex) {}
          });
        });
        Object.keys(allBlocks).forEach(function (id) {
          var block = allBlocks[id];
          var info = byHash[block.pool + ":" + block.data.split(":")[0]];
          if (info) block.effortInfo = info;
        });
        done();
      });
  }

  // Flags aux coin blocks that were merge-mined: their hashes are in the
  // parent's <parent>:auxBlocks:<aux> log (last 1000, see shareProcessor).
  // Sets block.mergedBy to the parent coin's symbol and block.mergedFinder
  // to the parent-chain worker that found it.
  var mergedHashCache = { at: 0, byPool: null };
  function markMergedBlocks(allBlocks, done) {
    loadMergedHashes(function (byPool) {
      Object.keys(allBlocks).forEach(function (id) {
        var block = allBlocks[id];
        var hashes = byPool[String(block.pool).toLowerCase()];
        if (!hashes) return;
        var hit = hashes[block.data.split(":")[0]];
        if (hit) {
          block.mergedBy = hit.by;
          block.mergedFinder = hit.worker;
        }
      });
      done();
    });
  }

  // aux coin -> block hash -> { by, worker } from those logs; {} on error
  function loadMergedHashes(cback) {
    // the aux logs hold up to 1000 entries per coin; parse them at most every 15s
    if (mergedHashCache.byPool && Date.now() - mergedHashCache.at < 15000) {
      return cback(mergedHashCache.byPool);
    }
    var lookups = [];
    Object.keys(mergedMiningInfo).forEach(function (parent) {
      mergedMiningInfo[parent].auxCoins.forEach(function (aux) {
        lookups.push({ parent: parent, aux: aux.name });
      });
    });
    if (!lookups.length || !redisStats) return cback({});
    redisStats.multi(
      lookups.map(function (l) {
        return ["lrange", l.parent + ":auxBlocks:" + l.aux, 0, -1];
      }),
    ).exec(function (err, replies) {
      if (err || !replies) return cback({});
      var byPool = {};
      lookups.forEach(function (l, i) {
        var parentSymbol = ((poolConfigs[l.parent] && poolConfigs[l.parent].coin.symbol) || l.parent).toUpperCase();
        var hashes = (byPool[l.aux.toLowerCase()] = byPool[l.aux.toLowerCase()] || {});
        (replies[i] || []).forEach(function (entry) {
          try {
            var e = JSON.parse(entry);
            if (e.accepted && e.hash) hashes[e.hash] = { by: parentSymbol, worker: e.worker || null };
          } catch (ex) {}
        });
      });
      mergedHashCache = { at: Date.now(), byPool: byPool };
      cback(byPool);
    });
  }

  // Blocks an address found on all coins: { last24h, total }. Counted from
  // the full block sets, because getBlocks only has the latest 50 confirmed
  // ones per coin. Merge-mined blocks count for the parent-chain address
  // too, like in the miner page's list. Orphaned blocks are not counted.
  // With sinceMs (ms timestamp) also { since }: the blocks found from then on.
  this.getMinerBlockCounts = function (address, sinceMs, cback) {
    var since = Date.now() - 24 * 60 * 60 * 1000;
    var counts = { last24h: 0, total: 0 };
    if (sinceMs) counts.since = 0;
    var isMiner = function (worker) {
      return String(worker || "").split(".")[0] === address;
    };
    loadMergedHashes(function (byPool) {
      async.each(
        redisClients,
        function (client, done) {
          var commands = [];
          client.coins.forEach(function (coin) {
            ["Pending", "Confirmed", "Pending:solo", "Confirmed:solo"].forEach(function (set) {
              commands.push(["smembers", coin + ":blocks" + set]);
            });
          });
          client.client.multi(commands).exec(function (err, replies) {
            if (err || !replies) return done(err || new Error("no reply"));
            replies.forEach(function (blocks, i) {
              var merged = byPool[client.coins[Math.floor(i / 4)].toLowerCase()] || {};
              (blocks || []).forEach(function (data) {
                var parts = data.split(":"); // hash:txHash:height:worker:time
                var hit = merged[parts[0]];
                if (!isMiner(parts[3]) && !(hit && isMiner(hit.worker))) return;
                counts.total++;
                var time = parseInt(parts[4], 10);
                if (time >= since) counts.last24h++;
                if (sinceMs && time >= sinceMs) counts.since++;
              });
            });
            done();
          });
        },
        function (err) {
          cback(err, counts);
        },
      );
    });
  };

  function gatherStatHistory() {
    var retentionTime = (
      (Date.now() / 1000 - portalConfig.website.stats.historicalRetention) |
      0
    ).toString();
    redisStats.zrangebyscore(
      ["statHistory", retentionTime, "+inf"],
      function (err, replies) {
        if (err) {
          logger.error(
            logSystem,
            "Historics",
            "Error when trying to grab historical stats " + JSON.stringify(err),
          );
          return;
        }
        for (var i = 0; i < replies.length; i++) {
          _this.statHistory.push(JSON.parse(replies[i]));
        }
        _this.statHistory = _this.statHistory.sort(function (a, b) {
          return a.time - b.time;
        });
        // Rebuild from the sorted history: a live sample may already have
        // been added while redis was answering, and appending the loaded
        // entries after it put the pool history (used by the charts) out
        // of time order
        _this.statPoolHistory = [];
        _this.statHistory.forEach(function (stats) {
          addStatPoolHistory(stats);
        });

        // Hard limit: keep only last 1000 entries to prevent unbounded growth
        var maxHistoryEntries = 1000;
        if (_this.statHistory.length > maxHistoryEntries) {
          var excess = _this.statHistory.length - maxHistoryEntries;
          _this.statHistory = _this.statHistory.slice(excess);
          logger.warning(
            logSystem,
            "Historics",
            "Stats history exceeded " +
              maxHistoryEntries +
              " entries, trimmed " +
              excess +
              " oldest entries",
          );
        }
        if (_this.statPoolHistory.length > maxHistoryEntries) {
          var excess = _this.statPoolHistory.length - maxHistoryEntries;
          _this.statPoolHistory = _this.statPoolHistory.slice(excess);
        }
      },
    );
  }

  function getWorkerStats(address) {
    address = address.split(".")[0];
    if (address.length > 0 && address.startsWith("t")) {
      for (var h in statHistory) {
        for (var pool in statHistory[h].pools) {
          statHistory[h].pools[pool].workers.sort(sortWorkersByHashrate);

          for (var w in statHistory[h].pools[pool].workers) {
            if (w.startsWith(address)) {
              if (history[w] == null) {
                history[w] = [];
              }
              if (workers[w] == null && stats.pools[pool].workers[w] != null) {
                workers[w] = stats.pools[pool].workers[w];
              }
              if (statHistory[h].pools[pool].workers[w].hashrate) {
                history[w].push({
                  time: statHistory[h].time,
                  hashrate: statHistory[h].pools[pool].workers[w].hashrate,
                });
              }
            }
          }
        }
      }
      return JSON.stringify({ workers: workers, history: history });
    }
    return null;
  }

  /*
  Merged (aux) coins: their shares are mined, and recorded, on the parent
  coin, so the aux coin's own pool shows no workers or hashrate. Solo
  workers that merge-mine a coin carry `merged` ("S256+VMESH", from their
  share's port). Each aux coin gets the hashrate merge-mining it:
  mergedWorkers (worker -> { hashrate, hashrateString, parent }),
  mergedHashrate(String), mergedMinerCount, mergedWorkerCount. Kept apart
  from hashrate/workers so global totals do not count the same hashes twice.
  */
  function addMergedHashrate(pools) {
    var auxBySymbol = {};
    Object.keys(mergedMiningInfo).forEach(function (parent) {
      mergedMiningInfo[parent].auxCoins.forEach(function (aux) {
        auxBySymbol[aux.symbol] = aux.name.toLowerCase();
      });
    });
    Object.keys(pools).forEach(function (name) {
      var mi = mergedMiningInfo[name];
      if (!mi || !mi.parents.length) return;
      pools[name].mergedWorkers = {};
      pools[name].mergedHashrate = 0;
    });
    Object.keys(pools).forEach(function (parentName) {
      var parent = pools[parentName];
      var parentSymbol = (parent.symbol || parentName).toUpperCase();
      Object.keys(parent.soloWorkers || {}).forEach(function (worker) {
        var w = parent.soloWorkers[worker];
        if (!w.merged || !(w.hashrate > 0)) return;
        String(w.merged).split("+").forEach(function (symbol) {
          var aux = pools[auxBySymbol[symbol]];
          if (!aux || !aux.mergedWorkers) return;
          aux.mergedWorkers[worker] = {
            name: worker,
            hashrate: w.hashrate,
            hashrateString: w.hashrateString,
            parent: parentSymbol,
            isSolo: true,
          };
          aux.mergedHashrate += w.hashrate;
        });
      });
    });
    Object.keys(pools).forEach(function (name) {
      var aux = pools[name];
      if (!aux.mergedWorkers) return;
      var miners = {};
      Object.keys(aux.mergedWorkers).forEach(function (w) {
        miners[w.split(".")[0]] = true;
      });
      aux.mergedWorkerCount = Object.keys(aux.mergedWorkers).length;
      aux.mergedMinerCount = Object.keys(miners).length;
      aux.mergedHashrateString = _this.getReadableHashRateString(aux.mergedHashrate);
    });
  }

  function addStatPoolHistory(stats) {
    var data = {
      time: stats.time,
      pools: {},
    };
    for (var pool in stats.pools) {
      data.pools[pool] = {
        hashrate: stats.pools[pool].hashrate,
        mergedHashrate: stats.pools[pool].mergedHashrate || 0,
        workerCount: stats.pools[pool].workerCount,
        blocks: stats.pools[pool].blocks,
        soloBlocks: stats.pools[pool].soloBlocks || {
          pending: 0,
          confirmed: 0,
          orphaned: 0,
        }, // ADD THIS
      };
    }
    _this.statPoolHistory.push(data);
  }

  var magnitude = 100000000;
  var coinPrecision = magnitude.toString().length - 1;

  function roundTo(n, digits) {
    if (digits === undefined) {
      digits = 0;
    }
    var multiplicator = Math.pow(10, digits);
    n = parseFloat((n * multiplicator).toFixed(11));
    var test = Math.round(n) / multiplicator;
    return +test.toFixed(digits);
  }

  var satoshisToCoins = function (satoshis) {
    return roundTo(satoshis / magnitude, coinPrecision);
  };

  var coinsToSatoshies = function (coins) {
    return Math.round(coins * magnitude);
  };

  function coinsRound(number) {
    return roundTo(number, coinPrecision);
  }

  function readableSeconds(t) {
    var seconds = Math.round(t);
    var minutes = Math.floor(seconds / 60);
    var hours = Math.floor(minutes / 60);
    var days = Math.floor(hours / 24);
    hours = hours - days * 24;
    minutes = minutes - days * 24 * 60 - hours * 60;
    seconds = seconds - days * 24 * 60 * 60 - hours * 60 * 60 - minutes * 60;
    if (days > 0) {
      return days + "d " + hours + "h " + minutes + "m " + seconds + "s";
    }
    if (hours > 0) {
      return hours + "h " + minutes + "m " + seconds + "s";
    }
    if (minutes > 0) {
      return minutes + "m " + seconds + "s";
    }
    return seconds + "s";
  }

  // Miner addresses go into HSCAN MATCH patterns as "<address>*", so a glob
  // character (* ? [ ]) or a short prefix would match other miners' entries.
  // Callers validate first; this is the last line of defence.
  var isLookupAddress = function (a) {
    return typeof a === "string" && /^[A-Za-z0-9]{20,100}$/.test(a);
  };
  this.isLookupAddress = isLookupAddress;

  this.getTotalSharesByAddress = function (address, cback) {
    var a = address.split(".")[0];
    if (!isLookupAddress(a)) return cback(0);
    var client = redisClients[0].client,
      coins = redisClients[0].coins,
      shares = [];

    var pindex = parseInt(0);
    var totalShares = parseFloat(0);

    async.each(
      _this.stats.pools,
      function (pool, pcb) {
        pindex++;
        var coin = String(_this.stats.pools[pool.name].name);

        // Get pool shares
        client.hscan(
          coin + ":shares:roundCurrent",
          0,
          "match",
          a + "*",
          "count",
          1000,
          function (error, poolResult) {
            if (error) {
              pcb(error);
              return;
            }

            // Get solo shares
            client.hscan(
              coin + ":shares:roundCurrent:solo",
              0,
              "match",
              a + "*",
              "count",
              1000,
              function (error, soloResult) {
                if (error) {
                  pcb(error);
                  return;
                }

                var workerShares = 0;

                // Process pool shares
                for (var i in poolResult[1]) {
                  if (Math.abs(i % 2) == 1) {
                    workerShares += parseFloat(poolResult[1][i]);
                  }
                }

                // Process solo shares
                for (var i in soloResult[1]) {
                  if (Math.abs(i % 2) == 1) {
                    workerShares += parseFloat(soloResult[1][i]);
                  }
                }

                if (workerShares > 0) {
                  totalShares += workerShares;
                }

                pcb();
              },
            );
          },
        );
      },
      function (err) {
        if (err) {
          cback(0);
          return;
        }
        cback(totalShares);
      },
    );
  };

  this.getBalanceByAddress = function (address, cback) {
    logger.debug(
      logSystem,
      "Balance",
      "Getting balance for address: " + address,
    );
    var fetchStart = Date.now();
    var a = address.split(".")[0];
    if (!isLookupAddress(a)) {
      return cback({ totalHeld: 0, totalPaid: 0, totalImmature: 0, balances: [] });
    }
    var client = redisClients[0].client,
      coins = redisClients[0].coins,
      balances = [];

    var totalHeld = parseFloat(0);
    var totalPaid = parseFloat(0);
    var totalImmature = parseFloat(0);

    async.each(
      _this.stats.pools,
      function (pool, pcb) {
        var coin = String(_this.stats.pools[pool.name].name);

        // get all immature balances from address
        client.hscan(
          coin + ":immature",
          0,
          "match",
          a + "*",
          "count",
          10000,
          function (error, pends) {
            // get all balances from address
            client.hscan(
              coin + ":balances",
              0,
              "match",
              a + "*",
              "count",
              10000,
              function (error, bals) {
                // get all payouts from address (POOL)
                client.hscan(
                  coin + ":payouts",
                  0,
                  "match",
                  a + "*",
                  "count",
                  10000,
                  function (error, pays) {
                    // get all payouts from address (SOLO)
                    client.hscan(
                      coin + ":payouts:solo",
                      0,
                      "match",
                      a + "*",
                      "count",
                      10000,
                      function (error, soloPays) {
                        // Also get solo balances and immature
                        client.hscan(
                          coin + ":balances:solo",
                          0,
                          "match",
                          a + "*",
                          "count",
                          10000,
                          function (error, soloBals) {
                            client.hscan(
                              coin + ":immature:solo",
                              0,
                              "match",
                              a + "*",
                              "count",
                              10000,
                              function (error, soloPends) {
                                var workerName = "";
                                var workers = {};

                                // Process pool payouts
                                for (var i in pays[1]) {
                                  if (Math.abs(i % 2) != 1) {
                                    workerName = String(pays[1][i]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                  } else {
                                    var paidAmount = parseFloat(pays[1][i]);
                                    workers[workerName].paid =
                                      coinsRound(paidAmount);
                                    totalPaid += paidAmount;
                                  }
                                }

                                // Process solo payouts
                                for (var i in soloPays[1]) {
                                  if (Math.abs(i % 2) != 1) {
                                    workerName = String(soloPays[1][i]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                    workers[workerName].isSolo = true;
                                  } else {
                                    var paidAmount = parseFloat(soloPays[1][i]);
                                    workers[workerName].paid =
                                      (workers[workerName].paid || 0) +
                                      coinsRound(paidAmount);
                                    totalPaid += paidAmount;
                                  }
                                }

                                // Process pool balances
                                for (var b in bals[1]) {
                                  if (Math.abs(b % 2) != 1) {
                                    workerName = String(bals[1][b]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                  } else {
                                    var balAmount = parseFloat(bals[1][b]);
                                    workers[workerName].balance =
                                      coinsRound(balAmount);
                                    totalHeld += balAmount;
                                  }
                                }

                                // Process solo balances
                                for (var b in soloBals[1]) {
                                  if (Math.abs(b % 2) != 1) {
                                    workerName = String(soloBals[1][b]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                    workers[workerName].isSolo = true;
                                  } else {
                                    var balAmount = parseFloat(soloBals[1][b]);
                                    workers[workerName].balance =
                                      (workers[workerName].balance || 0) +
                                      coinsRound(balAmount);
                                    totalHeld += balAmount;
                                  }
                                }

                                // Process pool immature
                                for (var b in pends[1]) {
                                  if (Math.abs(b % 2) != 1) {
                                    workerName = String(pends[1][b]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                  } else {
                                    var pendingAmount = parseFloat(pends[1][b]);
                                    workers[workerName].immature =
                                      coinsRound(pendingAmount);
                                    totalImmature += pendingAmount;
                                  }
                                }

                                // Process solo immature
                                for (var b in soloPends[1]) {
                                  if (Math.abs(b % 2) != 1) {
                                    workerName = String(soloPends[1][b]);
                                    workers[workerName] =
                                      workers[workerName] || {};
                                    workers[workerName].isSolo = true;
                                  } else {
                                    var pendingAmount = parseFloat(
                                      soloPends[1][b],
                                    );
                                    workers[workerName].immature =
                                      (workers[workerName].immature || 0) +
                                      coinsRound(pendingAmount);
                                    totalImmature += pendingAmount;
                                  }
                                }

                                for (var w in workers) {
                                  balances.push({
                                    worker: String(w),
                                    balance: workers[w].balance,
                                    paid: workers[w].paid,
                                    immature: workers[w].immature,
                                    isSolo: workers[w].isSolo || false,
                                  });
                                }

                                pcb();
                              },
                            );
                          },
                        );
                      },
                    );
                  },
                );
              },
            );
          },
        );
      },
      function (err) {
        if (err) {
          callback("There was an error getting balances");
          return;
        }

        var fetchTime = Date.now() - fetchStart;
        logger.debug(
          logSystem,
          "Balance",
          "Balance retrieved in " + fetchTime + "ms for " + address,
        );
        cback({
          totalHeld: coinsRound(totalHeld),
          totalPaid: coinsRound(totalPaid),
          totalImmature: coinsRound(totalImmature),
          balances,
        });
      },
    );
  };

  var lastActiveCounts = {};

  this.getGlobalStats = function (callback) {
    var statsStart = Date.now();

    var statGatherTime = (Date.now() / 1000) | 0;

    var allCoinStats = {};

    async.each(
      redisClients,
      function (client, callback) {
        var windowTime = (
          (Date.now() / 1000 - portalConfig.website.stats.hashrateWindow) |
          0
        ).toString();
        var redisCommands = [];

        var redisCommandTemplates = [
          ["zremrangebyscore", ":hashrate", "-inf", "(" + windowTime],
          ["zrangebyscore", ":hashrate", windowTime, "+inf"],
          ["hgetall", ":stats"],
          ["scard", ":blocksPending"],
          ["scard", ":blocksConfirmed"],
          ["scard", ":blocksKicked"],
          ["smembers", ":blocksPending"],
          ["smembers", ":blocksConfirmed"],
          ["hgetall", ":shares:roundCurrent"],
          ["hgetall", ":shares:roundCurrent:solo"],
          ["zrangebyscore", ":hashrate:solo", windowTime, "+inf"],
          ["hgetall", ":blocksPendingConfirms"],
          ["zrevrange", ":payments", 0, 99],
          ["hgetall", ":shares:timesCurrent"],
          ["scard", ":blocksPending:solo"], // index 14
          ["scard", ":blocksConfirmed:solo"], // index 15
          ["scard", ":blocksKicked:solo"], // index 16
          ["smembers", ":blocksPending:solo"], // index 17
          ["smembers", ":blocksConfirmed:solo"], // index 18
          ["hgetall", ":shares:timesCurrent:solo"], // index 19
          ["hgetall", ":shares:diffCurrent"], // index 20
          ["hgetall", ":shares:diffCurrent:solo"], // index 21
          ["zrange", ":shares:bestDiff", "0", "-1", "WITHSCORES"], // index 22
          ["zrange", ":shares:bestDiff:solo", "0", "-1", "WITHSCORES"], // index 23
          // drop solo hashrate samples older than the window, like :hashrate above
          // (appended last so the reply indexes above stay the same)
          ["zremrangebyscore", ":hashrate:solo", "-inf", "(" + windowTime], // index 24
          // pool effort: work since the pool's last block, and the last 10 block efforts
          ["get", ":shares:effortCurrent"], // index 25
          ["lrange", ":effortHistory", 0, 9], // index 26
          ["hgetall", ":workerConns"], // index 27: live connections (workerConns.js)
        ];

        //var commandsPerCoin = redisCommandTemplates.length;
        var commandsPerCoin = 28; // Hardcode this to be sure

        // ENHANCED: Solo mining data indices
        var soloSharesIndex = 9; // :shares:roundCurrent:solo position
        var soloHashrateIndex = 10; // :hashrate:solo position
        //console.log('Redis client coins array:', JSON.stringify(client.coins));
        //console.log('Array length:', client.coins.length);

        client.coins.map(function (coin) {
          redisCommandTemplates.map(function (t) {
            var clonedTemplates = t.slice(0);
            clonedTemplates[1] = coin + clonedTemplates[1];
            redisCommands.push(clonedTemplates);
          });
        });

        function getLastBlock(blocks) {
          if (!Array.isArray(blocks) || blocks.length === 0) return null;

          return blocks.reduce((latest, block) => {
            const latestTimestamp = parseInt(latest.split(":")[4], 10);
            const currentTimestamp = parseInt(block.split(":")[4], 10);
            return currentTimestamp > latestTimestamp ? block : latest;
          });
        }

        client.client.multi(redisCommands).exec(function (err, replies) {
          if (err) {
            logger.error(
              logSystem,
              "Global",
              "Redis error getting stats for " +
                client.coins.join(", ") +
                ": " +
                JSON.stringify(err),
            );
            callback(err);
          } else {
            //console.log('=== DEBUG: Processing coins ===');
            //console.log('Coins to process:', client.coins);
            //console.log('Total replies length:', replies.length);
            //console.log('Commands per coin:', commandsPerCoin);
            //console.log('Expected replies:', client.coins.length * commandsPerCoin);
            // Fix: Only process actual coins, not undefined entries
            for (
              var i = 0;
              i < client.coins.length * commandsPerCoin;
              i += commandsPerCoin
            ) {
              var coinIndex = Math.floor(i / commandsPerCoin);
              var coinName = client.coins[coinIndex];
              //console.log('Processing coin:', coinName, 'at index:', coinIndex, 'reply index:', i);
              // Skip if no coin name or config
              if (!coinName || !poolConfigs[coinName]) {
                continue;
              }

              const isValidBlock =
                Array.isArray(replies[i + 6]) && Array.isArray(replies[i + 7]);
              const combinedReplies = isValidBlock
                ? [...replies[i + 7], ...replies[i + 6]]
                : null;

              const PendingBlocks = (replies[i + 6] || []).sort(sortBlocks);
              const ConfirmedBlocks = (replies[i + 7] || [])
                .sort(sortBlocks)
                .slice(0, 50);

              // Solo block details (actual block data)
              const soloPendingBlocks = (replies[i + 17] || []).sort(
                sortBlocks,
              );
              const soloConfirmedBlocks = (replies[i + 18] || [])
                .sort(sortBlocks)
                .slice(0, 50);
              const allSoloBlocks = [
                ...(replies[i + 18] || []),
                ...(replies[i + 17] || []),
              ];

              // Get the most recent block from either pool or solo
              const lastPoolBlockStr = combinedReplies
                ? getLastBlock(combinedReplies)
                : null;
              const lastSoloBlockStr =
                allSoloBlocks.length > 0 ? getLastBlock(allSoloBlocks) : null;

              // Determine which block is more recent
              let lastBlockStr = null;
              if (lastPoolBlockStr && lastSoloBlockStr) {
                const poolTime = parseInt(lastPoolBlockStr.split(":")[4], 10);
                const soloTime = parseInt(lastSoloBlockStr.split(":")[4], 10);
                lastBlockStr =
                  poolTime > soloTime ? lastPoolBlockStr : lastSoloBlockStr;
              } else {
                lastBlockStr = lastPoolBlockStr || lastSoloBlockStr;
              }

              const blocks = {
                pending: (replies[i + 3] || 0) + (replies[i + 14] || 0), // Pool pending + Solo pending
                confirmed: (replies[i + 4] || 0) + (replies[i + 15] || 0), // Pool confirmed + Solo confirmed
                orphaned: (replies[i + 5] || 0) + (replies[i + 16] || 0), // Pool orphaned + Solo orphaned
                lastblock: lastBlockStr
                  ? parseInt(lastBlockStr.split(":")[2], 10)
                  : null,
                //lastblock_time: lastBlockStr ? parseInt(lastBlockStr.split(':')[4], 10) : null 	// in miliseconds
                lastblock_time: lastBlockStr
                  ? Math.floor(parseInt(lastBlockStr.split(":")[4], 10) / 1000)
                  : null, // in second
              };

              // Separate counts for display purposes
              const poolBlocks = {
                pending: replies[i + 3] || 0,
                confirmed: replies[i + 4] || 0,
                orphaned: replies[i + 5] || 0,
                lastblock: lastPoolBlockStr
                  ? parseInt(lastPoolBlockStr.split(":")[2], 10)
                  : null,
                //lastblock_time: lastPoolBlockStr ? parseInt(lastPoolBlockStr.split(':')[4], 10) : null	// in miliseconds
                lastblock_time: lastPoolBlockStr
                  ? Math.floor(
                      parseInt(lastPoolBlockStr.split(":")[4], 10) / 1000,
                    )
                  : null, // in seconds
              };

              const soloBlocks = {
                pending: replies[i + 14] || 0,
                confirmed: replies[i + 15] || 0,
                orphaned: replies[i + 16] || 0,
                lastblock: lastSoloBlockStr
                  ? parseInt(lastSoloBlockStr.split(":")[2], 10)
                  : null,
                //lastblock_time: lastSoloBlockStr ? parseInt(lastSoloBlockStr.split(':')[4], 10) : null	// in miliseconds
                lastblock_time: lastSoloBlockStr
                  ? Math.floor(
                      parseInt(lastSoloBlockStr.split(":")[4], 10) / 1000,
                    )
                  : null, // in seconds
              };

              var coinStats = {
                name: coinName,
                // shown name, e.g. "VargaMesh" for vargamesh;
                // coin files without displayName show the capitalized pool name
                displayName:
                  poolConfigs[coinName].coin.displayName ||
                  coinName.charAt(0).toUpperCase() + coinName.slice(1),
                symbol: poolConfigs[coinName].coin.symbol.toUpperCase(),
                algorithm: poolConfigs[coinName].coin.algorithm,
                blockTime: poolConfigs[coinName].coin.blockTime,
                poolType:
                  poolConfigs[coinName]?.paymentProcessing?.soloMining === true
                    ? "PROP/SOLO"
                    : "PROP",
                payout_system: "PROP/SOLO",
                payout_systems: "[PROP,SOLO]",
                soloMining:
                  poolConfigs[coinName]?.paymentProcessing?.soloMining || false,
                paymentMode:
                  poolConfigs[coinName]?.paymentProcessing?.paymentMode || 0,
                minimumPayment:
                  poolConfigs[coinName]?.paymentProcessing?.minimumPayment || 0,
                poolFee: poolConfigs[coinName]?.paymentProcessing?.poolFee || 0,
                soloFee: poolConfigs[coinName]?.paymentProcessing?.soloFee || 0,
                ...mergedMiningStats(coinName),
                stratum: portsStats(coinName),
                hashrates: replies[i + 1],
                poolStats: {
                  blockheight: replies[i + 2]
                    ? replies[i + 2].networkBlocks || 0
                    : 0, // Current blockchain height
                  lastblock: blocks.lastblock || null, // Last found block number
                  lastblock_shared: poolBlocks.lastblock || null,
                  lastblock_solo: soloBlocks.lastblock || null,
                  //lastblock_time: blocks.lastblock_time || null, 							// Last block timestamp	in seconds
                  timesincelast: blocks.lastblock_time
                    ? Math.floor(Date.now() / 1000) - blocks.lastblock_time
                    : null, // Time since last block in seconds
                  timesincelast_shared: poolBlocks.lastblock_time
                    ? Math.floor(Date.now() / 1000) - poolBlocks.lastblock_time
                    : null,
                  timesincelast_solo: soloBlocks.lastblock_time
                    ? Math.floor(Date.now() / 1000) - soloBlocks.lastblock_time
                    : null,
                  validBlocks: replies[i + 2]
                    ? replies[i + 2].validBlocks || 0
                    : 0,
                  validShares: replies[i + 2]
                    ? replies[i + 2].validShares || 0
                    : 0,
                  invalidShares: replies[i + 2]
                    ? replies[i + 2].invalidShares || 0
                    : 0,
                  totalPaid: replies[i + 2] ? replies[i + 2].totalPaid || 0 : 0,
                  networkBlocks: replies[i + 2]
                    ? replies[i + 2].networkBlocks || 0
                    : 0,
                  networkHash: replies[i + 2]
                    ? replies[i + 2].networkHash || 0
                    : 0,
                  networkHashString: getReadableNetworkHashRateString(
                    replies[i + 2] ? replies[i + 2].networkHash || 0 : 0,
                  ),
                  networkDiff: replies[i + 2]
                    ? replies[i + 2].networkDiff || 0
                    : 0,
                  networkConnections: replies[i + 2]
                    ? replies[i + 2].networkConnections || 0
                    : 0,
                  networkVersion: replies[i + 2]
                    ? replies[i + 2].networkSubVersion ||
                      replies[i + 2].networkVersion
                    : 0,
                  networkProtocolVersion: replies[i + 2]
                    ? replies[i + 2].networkProtocolVersion || 0
                    : 0,
                },

                blocks: blocks, // Total combined blocks
                poolBlocks: poolBlocks, // Pool-only blocks
                soloBlocks: soloBlocks, // Solo-only blocks

                poolPending: {
                  blocks: PendingBlocks,
                  confirms: replies[i + 11] || {},
                },
                poolConfirmed: {
                  blocks: ConfirmedBlocks,
                },

                soloPending: {
                  blocks: soloPendingBlocks,
                  confirms: replies[i + 11] || {},
                },
                soloConfirmed: {
                  blocks: soloConfirmedBlocks,
                },

                payments: [],
                currentRoundShares: replies[i + 8] || {},
                currentRoundSharesSolo: replies[i + soloSharesIndex] || {},
                soloHashrates: replies[i + soloHashrateIndex],
                currentRoundTimesPool: replies[i + 13] || {}, // Pool worker times
                currentRoundTimesSolo: replies[i + 19] || {}, // Solo worker times
                currentRoundTimes: {}, // Will be populated with actual worker times
                lastShareDiffPool: replies[i + 20] || {}, // Pool worker last-share diffs
                lastShareDiffSolo: replies[i + 21] || {}, // Solo worker last-share diffs
                bestShareDiffPool: replies[i + 22] || [], // Pool worker best-share diffs (flat zrange withscores)
                bestShareDiffSolo: replies[i + 23] || [], // Solo worker best-share diffs (flat zrange withscores)
                effortWork: parseFloat(replies[i + 25]) || 0, // pool effort work since the last block
                effortHistory: replies[i + 26] || [], // last 10 block efforts (JSON, newest first)
                workerConns: replies[i + 27] || {}, // live connections, see workerConns below
                maxRoundTime: 0,
                shareCount: 0,
              };
              // Process payments data
              coinStats.payments = [];
              var paymentsData = replies[i + 12];

              if (paymentsData && Array.isArray(paymentsData)) {
                var validPayments = 0;
                // Process payments, ensuring we handle them correctly
                for (var j = 0; j < paymentsData.length && j < 100; j++) {
                  try {
                    var payment = JSON.parse(paymentsData[j]);

                    // Validate payment object has required fields
                    if (payment && payment.time) {
                      validPayments++;
                      // Ensure all required fields exist with defaults
                      payment.blocks = payment.blocks || "";
                      payment.miners = payment.miners || 0;
                      payment.shares = payment.shares || 0;
                      payment.amounts = payment.amounts || {};
                      payment.paid = payment.paid || 0;
                      payment.txid = payment.txid || "";
                      payment.isSolo = payment.isSolo || false;

                      coinStats.payments.push(payment);
                    }
                  } catch (e) {
                    logger.warning(
                      logSystem,
                      coinName,
                      "Invalid payment data skipped",
                    );
                  }
                }
                // Sort payments by time (newest first)
                coinStats.payments.sort(function (a, b) {
                  return (b.time || 0) - (a.time || 0);
                });

                // Keep only 25 most recent for display
                coinStats.payments = coinStats.payments.slice(0, 25);
              }
              allCoinStats[coinStats.name] = coinStats;
            }
            // sort pools alphabetically
            allCoinStats = sortPoolsByName(allCoinStats);
            callback();
          }
        });
      },
      function (err) {
        if (err) {
          logger.error(
            logSystem,
            "Global",
            "error getting all stats" + JSON.stringify(err),
          );
          callback();
          return;
        }

        var portalStats = {
          time: statGatherTime,
          global: {
            miners: 0, // Total active miners only
            workers: 0, // Total active workers only
            hashrate: 0,
            hashrateString: null,
          },
          algos: {},
          pools: allCoinStats,
        };

        Object.keys(allCoinStats).forEach(function (coin) {
          var coinStats = allCoinStats[coin];

          // Initialize all collections
          coinStats.poolWorkers = {}; // Pool workers only
          coinStats.soloWorkers = {}; // Solo workers only
          coinStats.workers = {}; // ALL workers combined
          coinStats.miners = {}; // ALL miners combined

          coinStats.poolShares = 0;
          coinStats.soloShares = 0;
          coinStats.shares = 0;

          // Process pool hashrates
          coinStats.hashrates.forEach(function (ins) {
            var parts = ins.split(":");
            var workerShares = parseFloat(parts[0]);
            var miner = parts[1].split(".")[0];
            var worker = parts[1];
            // parts[0] is already the real assigned difficulty
            // (shareData.difficulty from shareProcessor.js), not a
            // normalized share-count — no multiplier needed here.
            var diff = workerShares;

            if (workerShares > 0) {
              coinStats.poolShares += workerShares;
              coinStats.shares += workerShares;

              // Build pool worker stats
              if (worker in coinStats.poolWorkers) {
                coinStats.poolWorkers[worker].shares += workerShares;
                coinStats.poolWorkers[worker].diff = diff;
              } else {
                coinStats.poolWorkers[worker] = {
                  name: worker,
                  diff: diff,
                  shares: workerShares,
                  invalidshares: 0,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                  paid: 0,
                  balance: 0,
                };
              }

              // Add to combined workers
              if (worker in coinStats.workers) {
                coinStats.workers[worker].shares += workerShares;
                coinStats.workers[worker].diff = diff;
              } else {
                coinStats.workers[worker] = {
                  name: worker,
                  diff: diff,
                  shares: workerShares,
                  invalidshares: 0,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                  paid: 0,
                  balance: 0,
                };
              }

              // Build miner stats
              if (miner in coinStats.miners) {
                coinStats.miners[miner].shares += workerShares;
              } else {
                coinStats.miners[miner] = {
                  name: miner,
                  shares: workerShares,
                  invalidshares: 0,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                };
              }
            } else {
              // Handle invalid shares
              if (worker in coinStats.poolWorkers) {
                coinStats.poolWorkers[worker].invalidshares -= workerShares;
                coinStats.poolWorkers[worker].diff = diff;
              } else {
                coinStats.poolWorkers[worker] = {
                  name: worker,
                  diff: diff,
                  shares: 0,
                  invalidshares: -workerShares,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                  paid: 0,
                  balance: 0,
                };
              }

              // Add to combined workers
              if (worker in coinStats.workers) {
                coinStats.workers[worker].invalidshares -= workerShares;
                coinStats.workers[worker].diff = diff;
              } else {
                coinStats.workers[worker] = {
                  name: worker,
                  diff: diff,
                  shares: 0,
                  invalidshares: -workerShares,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                  paid: 0,
                  balance: 0,
                };
              }

              // Build miner stats
              if (miner in coinStats.miners) {
                coinStats.miners[miner].invalidshares -= workerShares;
              } else {
                coinStats.miners[miner] = {
                  name: miner,
                  shares: 0,
                  invalidshares: -workerShares,
                  currRoundShares: 0,
                  currRoundTime: 0,
                  hashrate: null,
                  hashrateString: null,
                  luckDays: null,
                  luckHours: null,
                };
              }
            }
          });

          // For PROP pools, include all miners with currentRoundShares
          if (coinStats.paymentMode === "prop") {
            for (var worker in coinStats.currentRoundShares) {
              var miner = worker.split(".")[0];
              var shareAmount = parseFloat(
                coinStats.currentRoundShares[worker],
              );

              // Add to poolWorkers if not already present
              if (!(worker in coinStats.poolWorkers)) {
                coinStats.poolWorkers[worker] = {
                  name: worker,
                  diff: 0,
                  shares: 0,
                  invalidshares: 0,
                  currRoundShares: shareAmount,
                  currRoundTime: 0,
                  hashrate: 0,
                  hashrateString: "0 H/s",
                  luckDays: "Infinity",
                  luckHours: "Infinity",
                  luckMinute: "Infinity",
                  paid: 0,
                  balance: 0,
                };
              }

              // Add to combined workers if not already present
              if (!(worker in coinStats.workers)) {
                coinStats.workers[worker] = {
                  name: worker,
                  diff: 0,
                  shares: 0,
                  invalidshares: 0,
                  currRoundShares: shareAmount,
                  currRoundTime: 0,
                  hashrate: 0,
                  hashrateString: "0 H/s",
                  luckDays: "Infinity",
                  luckHours: "Infinity",
                  luckMinute: "Infinity",
                  paid: 0,
                  balance: 0,
                };
              }

              // Add to miners if not already present
              if (!(miner in coinStats.miners)) {
                coinStats.miners[miner] = {
                  name: miner,
                  shares: 0,
                  invalidshares: 0,
                  currRoundShares: shareAmount,
                  currRoundTime: 0,
                  hashrate: 0,
                  hashrateString: "0 H/s",
                  luckDays: "Infinity",
                  luckHours: "Infinity",
                  luckMinute: "Infinity",
                };
              }
            }
          }

          // Process solo miners
          if (coinStats.soloHashrates && coinStats.soloHashrates.length > 0) {
            coinStats.soloHashrates.forEach(function (ins) {
              var parts = ins.split(":");
              var workerShares = parseFloat(parts[0]);
              var miner = parts[1].split(".")[0];
              var worker = parts[1];
              // parts[0] is already the real assigned difficulty
              // (shareData.difficulty from shareProcessor.js), not a
              // normalized share-count — no multiplier needed here.
              var diff = workerShares;

              if (workerShares > 0) {
                coinStats.soloShares += workerShares;
                coinStats.shares += workerShares;

                // Build solo worker stats
                if (worker in coinStats.soloWorkers) {
                  coinStats.soloWorkers[worker].shares += workerShares;
                  coinStats.soloWorkers[worker].diff = diff;
                } else {
                  coinStats.soloWorkers[worker] = {
                    name: worker,
                    diff: diff,
                    shares: workerShares,
                    invalidshares: 0,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                    paid: 0,
                    balance: 0,
                    isSolo: true,
                  };
                }
                // aux coins this worker merge-mines ("S256+VMESH"), from the share's port
                if (parts[3]) coinStats.soloWorkers[worker].merged = parts[3];
                // aux coins it gave no payout address for ("S256=s256+VMESH=vmesh": symbol=password parameter)
                if (parts[4]) coinStats.soloWorkers[worker].mergedMissing = parts[4];

                // Add/update combined workers
                if (worker in coinStats.workers) {
                  coinStats.workers[worker].shares += workerShares;
                  coinStats.workers[worker].diff = diff;
                  coinStats.workers[worker].isSolo = true;
                } else {
                  coinStats.workers[worker] = {
                    name: worker,
                    diff: diff,
                    shares: workerShares,
                    invalidshares: 0,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                    paid: 0,
                    balance: 0,
                    isSolo: true,
                  };
                }

                // Add/update miners
                if (miner in coinStats.miners) {
                  coinStats.miners[miner].shares += workerShares;
                } else {
                  coinStats.miners[miner] = {
                    name: miner,
                    shares: workerShares,
                    invalidshares: 0,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                  };
                }
              } else {
                // Handle invalid solo shares
                if (worker in coinStats.soloWorkers) {
                  coinStats.soloWorkers[worker].invalidshares -= workerShares;
                  coinStats.soloWorkers[worker].diff = diff;
                } else {
                  coinStats.soloWorkers[worker] = {
                    name: worker,
                    diff: diff,
                    shares: 0,
                    invalidshares: -workerShares,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                    paid: 0,
                    balance: 0,
                    isSolo: true,
                  };
                }

                // Update combined workers
                if (worker in coinStats.workers) {
                  coinStats.workers[worker].invalidshares -= workerShares;
                  coinStats.workers[worker].diff = diff;
                  coinStats.workers[worker].isSolo = true;
                } else {
                  coinStats.workers[worker] = {
                    name: worker,
                    diff: diff,
                    shares: 0,
                    invalidshares: -workerShares,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                    paid: 0,
                    balance: 0,
                    isSolo: true,
                  };
                }

                // Update miners
                if (miner in coinStats.miners) {
                  coinStats.miners[miner].invalidshares -= workerShares;
                } else {
                  coinStats.miners[miner] = {
                    name: miner,
                    shares: 0,
                    invalidshares: -workerShares,
                    currRoundShares: 0,
                    currRoundTime: 0,
                    hashrate: null,
                    hashrateString: null,
                    luckDays: null,
                    luckHours: null,
                  };
                }
              }
            });
          }

          // Sort miners
          coinStats.miners = sortMinersByHashrate(coinStats.miners);

          var shareMultiplier =
            Math.pow(2, 32) / algos[coinStats.algorithm].multiplier;
          // Calculate pool hashrate from pool shares only
          coinStats.hashrate =
            (shareMultiplier * (coinStats.poolShares || 0)) /
            portalConfig.website.stats.hashrateWindow;
          coinStats.hashrateString = _this.getReadableHashRateString(
            coinStats.hashrate,
          );

          var _blocktime = coinStats.blockTime || 90;
          var _networkHashRate = parseFloat(coinStats.poolStats.networkHash);
          // "Luck" (luckDays/Hours/Minute) is the expected time to find a
          // block at a hashrate: network difficulty x 2^32 hashes / hashrate.
          // It used to be network hashrate / hashrate x blockTime, which rests
          // on the daemon's hashrate estimate and the configured block time:
          // on a chain whose blocks come slower than its target (S256 at
          // 2026-10-16) it read 24x too short. That stays as the fallback
          // when the daemon reports no difficulty.
          var _netDiffForLuck = parseFloat(coinStats.poolStats.networkDiff) || 0;
          var _expectedSeconds = function (rate) {
            if (_netDiffForLuck > 0) return (_netDiffForLuck * 4294967296) / rate;
            return (_networkHashRate / rate) * _blocktime;
          };

          // Count pool miners (addresses in miners that are not in soloWorkers)
          var poolMinerCount = 0;
          for (var miner in coinStats.miners) {
            var minerAddress = miner.split(".")[0];
            var isSolo = false;
            // Check if this miner address has any solo workers
            for (var worker in coinStats.soloWorkers) {
              if (worker.startsWith(minerAddress)) {
                isSolo = true;
                break;
              }
            }
            if (!isSolo) {
              poolMinerCount++;
            }
          }
          coinStats.poolMinerCount = poolMinerCount;
          coinStats.minerCount = coinStats.poolMinerCount; // Keep for compatibility
          coinStats.workerCount = Object.keys(coinStats.workers).length;

          // ENHANCED: Calculate solo worker hashrates and luck, clean up inactive
          var inactiveSoloWorkers = [];
          for (var worker in coinStats.soloWorkers) {
            var _workerRate =
              (shareMultiplier * coinStats.soloWorkers[worker].shares) /
              portalConfig.website.stats.hashrateWindow;
            coinStats.soloWorkers[worker].luckDays = (
              _expectedSeconds(_workerRate) /
              (24 * 60 * 60)
            ).toFixed(3);
            coinStats.soloWorkers[worker].luckHours = (
              _expectedSeconds(_workerRate) /
              (60 * 60)
            ).toFixed(3);
            coinStats.soloWorkers[worker].luckMinute = (
              _expectedSeconds(_workerRate) /
              60
            ).toFixed(3);
            coinStats.soloWorkers[worker].hashrate = _workerRate;
            coinStats.soloWorkers[worker].hashrateString =
              _this.getReadableHashRateString(_workerRate);

            // Mark solo workers with 0 hashrate and 0 shares for cleanup
            if (
              _workerRate === 0 &&
              coinStats.soloWorkers[worker].shares === 0 &&
              coinStats.soloWorkers[worker].currRoundShares === 0
            ) {
              inactiveSoloWorkers.push(worker);
            }
          }
          // Remove inactive solo workers
          for (var i = 0; i < inactiveSoloWorkers.length; i++) {
            delete coinStats.soloWorkers[inactiveSoloWorkers[i]];
          }

          // Calculate total solo hashrate and count
          var totalSoloHashrate = 0;
          var totalSoloWorkers = 0;

          for (var worker in coinStats.soloWorkers) {
            totalSoloHashrate += coinStats.soloWorkers[worker].hashrate || 0;
            totalSoloWorkers++;
          }

          coinStats.soloHashrate = totalSoloHashrate;
          coinStats.soloHashrateString =
            _this.getReadableHashRateString(totalSoloHashrate);
          coinStats.soloWorkerCount = totalSoloWorkers; // - set soloWorkerCount here
          // NOW add to global hashrate AFTER solo hashrate is calculated
          portalStats.global.hashrate +=
            coinStats.hashrate + coinStats.soloHashrate;
          portalStats.global.hashrateString = _this.getReadableHashRateString(
            portalStats.global.hashrate,
          );

          var _shareTotal = parseFloat(0);
          var _maxTimeShare = parseFloat(0);

          // Process pool current round shares
          for (var worker in coinStats.currentRoundShares) {
            var miner = worker.split(".")[0];
            var shareAmount = parseFloat(coinStats.currentRoundShares[worker]);

            // Update poolWorkers
            if (worker in coinStats.poolWorkers) {
              coinStats.poolWorkers[worker].currRoundShares = shareAmount;
            }

            // Update combined workers
            if (worker in coinStats.workers) {
              coinStats.workers[worker].currRoundShares = shareAmount;
            }

            // Update miners
            if (miner in coinStats.miners) {
              coinStats.miners[miner].currRoundShares =
                (coinStats.miners[miner].currRoundShares || 0) + shareAmount;
            }

            _shareTotal += shareAmount;
          }

          // Process solo current round shares
          for (var worker in coinStats.currentRoundSharesSolo) {
            var miner = worker.split(".")[0];
            var shareAmount = parseFloat(
              coinStats.currentRoundSharesSolo[worker],
            );

            // Update soloWorkers
            if (worker in coinStats.soloWorkers) {
              coinStats.soloWorkers[worker].currRoundShares = shareAmount;
            }

            // Update combined workers (add to existing if pool+solo)
            if (worker in coinStats.workers) {
              coinStats.workers[worker].currRoundShares =
                (coinStats.workers[worker].currRoundShares || 0) + shareAmount;
            }

            // Update miners
            if (miner in coinStats.miners) {
              coinStats.miners[miner].currRoundShares =
                (coinStats.miners[miner].currRoundShares || 0) + shareAmount;
            }

            _shareTotal += shareAmount;
          }

          // Process pool worker round times (from the correct source)
          for (var worker in coinStats.currentRoundTimesPool) {
            var time = parseFloat(coinStats.currentRoundTimesPool[worker]);
            var miner = worker.split(".")[0];

            // Update poolWorkers
            if (worker in coinStats.poolWorkers) {
              coinStats.poolWorkers[worker].currRoundTime = time;
            }

            // Update combined workers
            if (worker in coinStats.workers) {
              coinStats.workers[worker].currRoundTime = Math.max(
                coinStats.workers[worker].currRoundTime || 0,
                time,
              );
            }

            // Update miners
            if (miner in coinStats.miners) {
              coinStats.miners[miner].currRoundTime = Math.max(
                coinStats.miners[miner].currRoundTime || 0,
                time,
              );
            }

            // Add to currentRoundTimes for backward compatibility
            coinStats.currentRoundTimes[worker] = time;

            if (_maxTimeShare < time) _maxTimeShare = time;
          }

          // Process solo worker round times
          for (var worker in coinStats.currentRoundTimesSolo) {
            var time = parseFloat(coinStats.currentRoundTimesSolo[worker]);
            var miner = worker.split(".")[0];

            // Update soloWorkers
            if (worker in coinStats.soloWorkers) {
              coinStats.soloWorkers[worker].currRoundTime = time;
            }

            // Update combined workers
            if (worker in coinStats.workers) {
              coinStats.workers[worker].currRoundTime = Math.max(
                coinStats.workers[worker].currRoundTime || 0,
                time,
              );
            }

            // Update miners
            if (miner in coinStats.miners) {
              coinStats.miners[miner].currRoundTime = Math.max(
                coinStats.miners[miner].currRoundTime || 0,
                time,
              );
            }

            // Add to currentRoundTimes for backward compatibility
            coinStats.currentRoundTimes[worker] = time;

            if (_maxTimeShare < time) _maxTimeShare = time;
          }

          // Process pool worker last-share difficulty
          for (var worker in coinStats.lastShareDiffPool) {
            var lastDiff = parseFloat(coinStats.lastShareDiffPool[worker]);

            // Update poolWorkers
            if (worker in coinStats.poolWorkers) {
              coinStats.poolWorkers[worker].lastShareDiff = lastDiff;
            }

            // Update combined workers
            if (worker in coinStats.workers) {
              coinStats.workers[worker].lastShareDiff = lastDiff;
            }
          }

          // Process solo worker last-share difficulty
          for (var worker in coinStats.lastShareDiffSolo) {
            var lastDiff = parseFloat(coinStats.lastShareDiffSolo[worker]);

            // Update soloWorkers
            if (worker in coinStats.soloWorkers) {
              coinStats.soloWorkers[worker].lastShareDiff = lastDiff;
            }

            // Update combined workers
            if (worker in coinStats.workers) {
              coinStats.workers[worker].lastShareDiff = lastDiff;
            }
          }

          // Live connections per worker: shares since connect summed over
          // the worker's connections, earliest connect, average ping and
          // difficulty. Entries
          // a thread stopped refreshing (restart, crash) are skipped.
          var _conns = {};
          var _connCutoff = Date.now() - 120000;
          Object.keys(coinStats.workerConns).forEach(function (field) {
            var e;
            try {
              e = JSON.parse(coinStats.workerConns[field]);
            } catch (ex) {
              return;
            }
            if (!e || !e.w || !(e.t >= _connCutoff)) return;
            var key = (e.solo ? "s|" : "p|") + e.w;
            var c = (_conns[key] = _conns[key] || {
              connections: 0, since: e.since, accepted: 0, stale: 0, rejected: 0, avgDiff: null, rtt: null,
              _rttSum: 0, _rttN: 0, _diffSum: 0, _diffN: 0,
            });
            c.connections++;
            c.since = Math.min(c.since, e.since);
            c.accepted += e.a || 0;
            c.stale += e.s || 0;
            c.rejected += e.r || 0;
            if (typeof e.rtt === "number") {
              c._rttSum += e.rtt;
              c._rttN++;
            }
            // Connections without a share yet (e.g. NiceHash standby) are
            // still at the port's start difficulty: not part of the average
            if (e.a > 0 && e.d > 0) {
              c._diffSum += e.d;
              c._diffN++;
            }
          });
          Object.keys(_conns).forEach(function (key) {
            var c = _conns[key];
            c.rtt = c._rttN ? Math.round((c._rttSum / c._rttN) * 10) / 10 : null;
            delete c._rttSum;
            delete c._rttN;
            c.avgDiff = c._diffN ? c._diffSum / c._diffN : null;
            delete c._diffSum;
            delete c._diffN;
          });
          workerConns[coinStats.name] = _conns;
          delete coinStats.workerConns;

          // ZRANGE WITHSCORES returns a flat [member, score, member, score, ...]
          // array — convert to worker -> bestDiff maps before merging
          var bestDiffPoolMap = {};
          for (var bi = 0; bi < coinStats.bestShareDiffPool.length; bi += 2) {
            bestDiffPoolMap[coinStats.bestShareDiffPool[bi]] = parseFloat(
              coinStats.bestShareDiffPool[bi + 1],
            );
          }
          var bestDiffSoloMap = {};
          for (var bi = 0; bi < coinStats.bestShareDiffSolo.length; bi += 2) {
            bestDiffSoloMap[coinStats.bestShareDiffSolo[bi]] = parseFloat(
              coinStats.bestShareDiffSolo[bi + 1],
            );
          }

          // Process pool worker best-share difficulty
          for (var worker in bestDiffPoolMap) {
            if (worker in coinStats.poolWorkers) {
              coinStats.poolWorkers[worker].bestShareDiff =
                bestDiffPoolMap[worker];
            }
            if (worker in coinStats.workers) {
              coinStats.workers[worker].bestShareDiff = bestDiffPoolMap[worker];
            }
          }

          // Process solo worker best-share difficulty
          for (var worker in bestDiffSoloMap) {
            if (worker in coinStats.soloWorkers) {
              coinStats.soloWorkers[worker].bestShareDiff =
                bestDiffSoloMap[worker];
            }
            if (worker in coinStats.workers) {
              coinStats.workers[worker].bestShareDiff = bestDiffSoloMap[worker];
            }
          }

          // Effort = work / network difficulty (1 = 100%, the expected work
          // for one block). Pool effort counts every miner since the pool's
          // last block; a solo worker's effort is its own round; pool-mode
          // workers share the pool round.
          var _netDiff = parseFloat(coinStats.poolStats.networkDiff) || 0;
          var _effortOf = function (work) {
            return _netDiff > 0 ? Math.round((work / _netDiff) * 10000) / 10000 : null;
          };
          var _sharedRound = 0;
          for (var worker in coinStats.currentRoundShares) {
            _sharedRound += parseFloat(coinStats.currentRoundShares[worker]) || 0;
          }
          var _recent = [];
          coinStats.effortHistory.forEach(function (entry) {
            try {
              var e = JSON.parse(entry);
              if (e && e.effort > 0) _recent.push(e.effort);
            } catch (ex) {}
          });
          coinStats.effort = {
            current: _effortOf(coinStats.effortWork),
            average10: _recent.length
              ? Math.round((_recent.reduce(function (a, b) { return a + b; }, 0) / _recent.length) * 10000) / 10000
              : null,
            averageBlocks: _recent.length,
            sharedRound: _effortOf(_sharedRound),
          };
          for (var worker in coinStats.soloWorkers) {
            coinStats.soloWorkers[worker].effort = _effortOf(
              coinStats.soloWorkers[worker].currRoundShares || 0,
            );
          }
          for (var worker in coinStats.poolWorkers) {
            coinStats.poolWorkers[worker].effort = coinStats.effort.sharedRound;
          }

          coinStats.shareCount = _shareTotal;
          coinStats.maxRoundTime = _maxTimeShare;
          coinStats.maxRoundTimeString = readableSeconds(_maxTimeShare);

          // Calculate worker hashrates and clean up inactive workers
          var inactiveWorkers = [];
          for (var worker in coinStats.workers) {
            var _workerRate =
              (shareMultiplier * coinStats.workers[worker].shares) /
              portalConfig.website.stats.hashrateWindow;
            coinStats.workers[worker].luckDays = (
              _expectedSeconds(_workerRate) /
              (24 * 60 * 60)
            ).toFixed(3);
            coinStats.workers[worker].luckHours = (
              _expectedSeconds(_workerRate) /
              (60 * 60)
            ).toFixed(3);
            coinStats.workers[worker].luckMinute = (
              _expectedSeconds(_workerRate) /
              60
            ).toFixed(3);
            coinStats.workers[worker].hashrate = _workerRate;
            coinStats.workers[worker].hashrateString =
              _this.getReadableHashRateString(_workerRate);

            // Mark completely inactive workers for cleanup
            if (
              _workerRate === 0 &&
              coinStats.workers[worker].shares === 0 &&
              coinStats.workers[worker].currRoundShares === 0
            ) {
              inactiveWorkers.push(worker);
            }
          }
          // Remove inactive workers
          for (var i = 0; i < inactiveWorkers.length; i++) {
            delete coinStats.workers[inactiveWorkers[i]];
          }

          // Calculate hashrates for poolWorkers and clean up inactive ones
          var inactivePoolWorkers = [];
          for (var worker in coinStats.poolWorkers) {
            var _workerRate =
              (shareMultiplier * coinStats.poolWorkers[worker].shares) /
              portalConfig.website.stats.hashrateWindow;
            coinStats.poolWorkers[worker].luckDays = (
              _expectedSeconds(_workerRate) /
              (24 * 60 * 60)
            ).toFixed(3);
            coinStats.poolWorkers[worker].luckHours = (
              _expectedSeconds(_workerRate) /
              (60 * 60)
            ).toFixed(3);
            coinStats.poolWorkers[worker].luckMinute = (
              _expectedSeconds(_workerRate) /
              60
            ).toFixed(3);
            coinStats.poolWorkers[worker].hashrate = _workerRate;
            coinStats.poolWorkers[worker].hashrateString =
              _this.getReadableHashRateString(_workerRate);

            // Mark workers with 0 hashrate and 0 shares for cleanup
            if (
              _workerRate === 0 &&
              coinStats.poolWorkers[worker].shares === 0 &&
              coinStats.poolWorkers[worker].currRoundShares === 0
            ) {
              inactivePoolWorkers.push(worker);
            }
          }
          // Remove inactive workers to prevent memory buildup
          for (var i = 0; i < inactivePoolWorkers.length; i++) {
            delete coinStats.poolWorkers[inactivePoolWorkers[i]];
          }

          // Count only ACTIVE workers and miners (those with hashrate > 0)
          var activePoolWorkerCount = 0;
          var activePoolMinerAddresses = {};
          var activeSoloWorkerCount = 0;
          var activeSoloMinerAddresses = {};

          // Count active pool workers
          for (var worker in coinStats.poolWorkers) {
            if (coinStats.poolWorkers[worker].hashrate > 0) {
              activePoolWorkerCount++;
              var minerAddress = worker.split(".")[0];
              activePoolMinerAddresses[minerAddress] = true;
            }
          }

          // Count active solo workers
          for (var worker in coinStats.soloWorkers) {
            if (coinStats.soloWorkers[worker].hashrate > 0) {
              activeSoloWorkerCount++;
              var minerAddress = worker.split(".")[0];
              activeSoloMinerAddresses[minerAddress] = true;
            }
          }

          // Set pool-level counts
          coinStats.poolMinerCount = Object.keys(
            activePoolMinerAddresses,
          ).length;
          coinStats.poolWorkerCount = activePoolWorkerCount;
          coinStats.soloMinerCount = Object.keys(
            activeSoloMinerAddresses,
          ).length;
          coinStats.soloWorkerCount = activeSoloWorkerCount;

          // Total counts for this pool
          coinStats.minerCount =
            coinStats.poolMinerCount + coinStats.soloMinerCount;
          coinStats.workerCount =
            coinStats.poolWorkerCount + coinStats.soloWorkerCount;

          coinStats.poolHashrate = coinStats.hashrate; // pool total
          coinStats.poolHashrateString = _this.getReadableHashRateString(
            coinStats.hashrate,
          );

          coinStats.hashrate = coinStats.hashrate + coinStats.soloHashrate; // Combined total
          coinStats.hashrateString = _this.getReadableHashRateString(
            coinStats.hashrate,
          );

          // Calculate luck using combined hashrate
          if (coinStats.hashrate > 0) {
            coinStats.luckDays = (
              _expectedSeconds(coinStats.hashrate) /
              (24 * 60 * 60)
            ).toFixed(3);
            coinStats.luckHours = (
              _expectedSeconds(coinStats.hashrate) /
              (60 * 60)
            ).toFixed(3);
            coinStats.luckMinute = (
              _expectedSeconds(coinStats.hashrate) /
              60
            ).toFixed(3);
          } else {
            coinStats.luckDays = "Infinity";
            coinStats.luckHours = "Infinity";
            coinStats.luckMinute = "Infinity";
          }

          // Logged only when the counts change, not every stats cycle
          var activeCounts =
            "Active counts - Pool miners: " +
            coinStats.poolMinerCount +
            ", Solo miners: " +
            coinStats.soloMinerCount +
            ", Pool workers: " +
            coinStats.poolWorkerCount +
            ", Solo workers: " +
            coinStats.soloWorkerCount;
          if (lastActiveCounts[coin] !== activeCounts) {
            lastActiveCounts[coin] = activeCounts;
            logger.debug(logSystem, coin, activeCounts);
          }

          // Calculate miner hashrates and clean up inactive miners
          var inactiveMiners = [];
          for (var miner in coinStats.miners) {
            var _workerRate =
              (shareMultiplier * coinStats.miners[miner].shares) /
              portalConfig.website.stats.hashrateWindow;
            coinStats.miners[miner].luckDays = (
              _expectedSeconds(_workerRate) /
              (24 * 60 * 60)
            ).toFixed(3);
            coinStats.miners[miner].luckHours = (
              _expectedSeconds(_workerRate) /
              (60 * 60)
            ).toFixed(3);
            coinStats.miners[miner].luckMinute = (
              _expectedSeconds(_workerRate) /
              60
            ).toFixed(3);
            coinStats.miners[miner].hashrate = _workerRate;
            coinStats.miners[miner].hashrateString =
              _this.getReadableHashRateString(_workerRate);

            // Mark inactive miners for cleanup
            if (
              _workerRate === 0 &&
              coinStats.miners[miner].shares === 0 &&
              coinStats.miners[miner].currRoundShares === 0
            ) {
              inactiveMiners.push(miner);
            }
          }
          // Remove inactive miners
          for (var i = 0; i < inactiveMiners.length; i++) {
            delete coinStats.miners[inactiveMiners[i]];
          }

          // sort workers by name
          coinStats.workers = sortWorkersByName(coinStats.workers);

          // ENHANCED: Sort solo workers and clean up solo data
          coinStats.soloWorkers = sortWorkersByName(coinStats.soloWorkers);

          /* algorithm specific global stats */
          var algo = coinStats.algorithm;
          if (!portalStats.algos.hasOwnProperty(algo)) {
            portalStats.algos[algo] = {
              // Remove generic activeMiners
              poolMiners: 0, // Active pool miners
              poolWorkers: 0, // Active pool workers
              soloMiners: 0, // Active solo miners
              soloWorkers: 0, // Active solo workers
              hashrate: 0,
              hashrateString: null,
              poolHashrate: 0,
              poolHashrateString: null,
              soloHashrate: 0,
              soloHashrateString: null,
            };
          }

          portalStats.algos[algo].poolMiners += coinStats.poolMinerCount;
          portalStats.algos[algo].poolWorkers += coinStats.poolWorkerCount;
          portalStats.algos[algo].soloMiners += coinStats.soloMinerCount;
          portalStats.algos[algo].soloWorkers += coinStats.soloWorkerCount;
          portalStats.algos[algo].hashrate += coinStats.hashrate;
          portalStats.algos[algo].poolHashrate += coinStats.poolHashrate;
          portalStats.algos[algo].soloHashrate += coinStats.soloHashrate || 0;

          // Reorganize coinStats fields by type
          var reorganizedStats = {
            // Basic info
            name: coinStats.name,
            displayName: coinStats.displayName,
            symbol: coinStats.symbol,
            algorithm: coinStats.algorithm,
            poolType: coinStats.poolType,
            soloMining: coinStats.soloMining,
            paymentMode: coinStats.paymentMode,
            minimumPayment: coinStats.minimumPayment,
            poolFee: coinStats.poolFee,
            soloFee: coinStats.soloFee,

            // Counts grouped together
            minerCount: coinStats.minerCount,
            workerCount: coinStats.workerCount,
            poolMinerCount: coinStats.poolMinerCount,
            poolWorkerCount: coinStats.poolWorkerCount,
            soloMinerCount: coinStats.soloMinerCount,
            soloWorkerCount: coinStats.soloWorkerCount,

            blocktime: coinStats.blockTime,
            blockheight: coinStats.poolStats.networkBlocks || 0, // Current blockchain height
            lastblock: coinStats.blocks.lastblock || null, // Last found block number
            //lastblock_time: coinStats.blocks.lastblock_time || null, // Last block timestamp in seconds
            lastblock_shared: coinStats.poolBlocks.lastblock || null,
            lastblock_solo: coinStats.soloBlocks.lastblock || null,
            timesincelast: coinStats.poolStats.timesincelast || null,
            timesincelast_shared:
              coinStats.poolStats.timesincelast_shared || null,
            timesincelast_solo: coinStats.poolStats.timesincelast_solo || null,

            payout_system: coinStats.payout_system,
            payout_systems: coinStats.payout_systems,

            // Merged mining (solo miners only)
            merged: coinStats.merged,
            merged_into: coinStats.merged_into,
            status: coinStats.status,
            merged_with: coinStats.merged_with,
            merge_mined_by: coinStats.merge_mined_by,

            // Stratum host and ports (what miners connect to)
            stratum: coinStats.stratum,
            mergedMining: coinStats.mergedMining,

            // Hashrates grouped together
            hashrate: coinStats.hashrate,
            hashrateString: coinStats.hashrateString,
            poolHashrate: coinStats.poolHashrate,
            poolHashrateString: coinStats.poolHashrateString,
            soloHashrate: coinStats.soloHashrate,
            soloHashrateString: coinStats.soloHashrateString,

            // Shares grouped together
            shareCount: coinStats.shareCount,
            poolShares: coinStats.poolShares,
            soloShares: coinStats.soloShares,

            // Pool effort: current, average of the last 10 blocks, shared round
            effort: coinStats.effort,

            // Luck stats
            luckDays: coinStats.luckDays,
            luckHours: coinStats.luckHours,
            luckMinute: coinStats.luckMinute,

            // Network stats
            poolStats: coinStats.poolStats,

            // Blocks
            blocks: coinStats.blocks,
            poolBlocks: coinStats.poolBlocks, // Pool-only blocks
            soloBlocks: coinStats.soloBlocks, // Solo-only blocks
            poolPending: coinStats.poolPending,
            poolConfirmed: coinStats.poolConfirmed,
            soloPending: coinStats.soloPending,
            soloConfirmed: coinStats.soloConfirmed,

            // Payments
            payments: coinStats.payments,

            // Current round data
            currentRoundShares: coinStats.currentRoundShares,
            currentRoundSharesSolo: coinStats.currentRoundSharesSolo,
            currentRoundTimes: coinStats.currentRoundTimes,
            maxRoundTime: coinStats.maxRoundTime,
            maxRoundTimeString: coinStats.maxRoundTimeString,

            // Workers and Miners
            miners: coinStats.miners, // ALL miners (pool + solo)
            workers: coinStats.workers, // ALL workers (pool + solo)
            poolWorkers: coinStats.poolWorkers, // Pool workers only
            soloWorkers: coinStats.soloWorkers, // Solo workers only
          };

          // Replace the original with reorganized
          allCoinStats[coinStats.name] = reorganizedStats;

          delete coinStats.hashrates;
          delete coinStats.soloHashrates; // NEW - Clean up solo hashrate data
          delete coinStats.currentRoundSharesSolo; // NEW - Clean up solo current round data
          delete coinStats.shares;
        });

        // Reset global workers count before recalculating
        portalStats.global.workers = 0;
        portalStats.global.miners = 0;

        // Track unique active miners globally
        var globalActiveMiners = new Set();

        // Count active workers and miners across all pools
        Object.keys(allCoinStats).forEach(function (coinName) {
          var coin = allCoinStats[coinName];

          // Count active pool workers/miners
          for (var worker in coin.poolWorkers) {
            if (coin.poolWorkers[worker].hashrate > 0) {
              portalStats.global.workers++;
              var minerAddress = worker.split(".")[0];
              globalActiveMiners.add(minerAddress);
            }
          }

          // Count active solo workers/miners
          for (var worker in coin.soloWorkers) {
            if (coin.soloWorkers[worker].hashrate > 0) {
              portalStats.global.workers++;
              var minerAddress = worker.split(".")[0];
              globalActiveMiners.add(minerAddress);
            }
          }
        });

        // Set global unique active miners
        portalStats.global.miners = globalActiveMiners.size;

        // Clean up the temporary flag
        Object.keys(portalStats.algos).forEach(function (algo) {
          delete portalStats.algos[algo].workersRecounted;
        });

        Object.keys(portalStats.algos).forEach(function (algo) {
          var algoStats = portalStats.algos[algo];
          algoStats.activeMiners =
            algoStats.activePoolMiners + algoStats.activeSoloMiners;
          algoStats.hashrateString = _this.getReadableHashRateString(
            algoStats.hashrate,
          );
          algoStats.poolHashrateString = _this.getReadableHashRateString(
            algoStats.poolHashrate || 0,
          );
          algoStats.soloHashrateString = _this.getReadableHashRateString(
            algoStats.soloHashrate || 0,
          );
        });

        addMergedHashrate(allCoinStats);

        _this.stats = portalStats;

        // save historical hashrate, not entire stats!
        var saveStats = JSON.parse(JSON.stringify(portalStats));
        Object.keys(saveStats.pools).forEach(function (pool) {
          delete saveStats.pools[pool].pending;
          delete saveStats.pools[pool].confirmed;
          delete saveStats.pools[pool].currentRoundShares;
          delete saveStats.pools[pool].currentRoundTimes;
          delete saveStats.pools[pool].payments;
          delete saveStats.pools[pool].miners;
          //delete saveStats.pools[pool].workers;
          if (saveStats.pools[pool].workers) {
            for (var worker in saveStats.pools[pool].workers) {
              saveStats.pools[pool].workers[worker] = {
                hashrate: saveStats.pools[pool].workers[worker].hashrate,
                hashrateString:
                  saveStats.pools[pool].workers[worker].hashrateString,
              };
            }
          }
          //delete saveStats.pools[pool].soloWorkers;
          if (saveStats.pools[pool].soloWorkers) {
            for (var worker in saveStats.pools[pool].soloWorkers) {
              saveStats.pools[pool].soloWorkers[worker] = {
                hashrate: saveStats.pools[pool].soloWorkers[worker].hashrate,
                hashrateString:
                  saveStats.pools[pool].soloWorkers[worker].hashrateString,
              };
            }
          }
          delete saveStats.pools[pool].soloPending;
          delete saveStats.pools[pool].soloConfirmed;
          // Keep: blocks, soloBlocks, hashrate, workerCount, etc.
        });
        _this.statsString = JSON.stringify(saveStats);
        _this.statHistory.push(saveStats);

        addStatPoolHistory(portalStats);

        var retentionTime =
          (Date.now() / 1000 - portalConfig.website.stats.historicalRetention) |
          0;

        // Time-based cleanup
        for (var i = 0; i < _this.statHistory.length; i++) {
          if (retentionTime < _this.statHistory[i].time) {
            if (i > 0) {
              _this.statHistory = _this.statHistory.slice(i);
              _this.statPoolHistory = _this.statPoolHistory.slice(i);
            }
            break;
          }
        }

        // Hard limit cleanup - keep only last 1000 entries
        var maxHistoryEntries = 1000;
        if (_this.statHistory.length > maxHistoryEntries) {
          var excess = _this.statHistory.length - maxHistoryEntries;
          _this.statHistory = _this.statHistory.slice(excess);
          _this.statPoolHistory = _this.statPoolHistory.slice(excess);
          logger.debug(
            logSystem,
            "Historics",
            "Trimmed " +
              excess +
              " excess history entries (keeping last " +
              maxHistoryEntries +
              ")",
          );
        }

        redisStats
          .multi([
            ["zadd", "statHistory", statGatherTime, _this.statsString],
            ["zremrangebyscore", "statHistory", "-inf", "(" + retentionTime],
          ])
          .exec(function (err, replies) {
            if (err) {
              logger.error(
                logSystem,
                "Historics",
                "Error saving stats history: " + JSON.stringify(err),
              );
            }
          });
        var statsTime = Date.now() - statsStart;
        logger.info(
          logSystem,
          "Global",
          "Stats collection completed in " + statsTime + "ms",
        );
        if (statsTime > 1000) {
          logger.warning(
            logSystem,
            "Global",
            "Slow stats collection detected: " + statsTime + "ms",
          );
        }
        callback();
      },
    );
  };

  function sortPoolsByName(objects) {
    var newObject = {};
    var sortedArray = sortProperties(objects, "name", false, false);
    for (var i = 0; i < sortedArray.length; i++) {
      var key = sortedArray[i][0];
      var value = sortedArray[i][1];
      newObject[key] = value;
    }
    return newObject;
  }

  function sortBlocks(a, b) {
    var as = parseInt(a.split(":")[2]);
    var bs = parseInt(b.split(":")[2]);
    if (as > bs) return -1;
    if (as < bs) return 1;
    return 0;
  }

  function sortWorkersByName(objects) {
    var newObject = {};
    var sortedArray = sortProperties(objects, "name", false, false);
    for (var i = 0; i < sortedArray.length; i++) {
      var key = sortedArray[i][0];
      var value = sortedArray[i][1];
      newObject[key] = value;
    }
    return newObject;
  }

  function sortMinersByHashrate(objects) {
    var newObject = {};
    var sortedArray = sortProperties(objects, "shares", true, true);
    for (var i = 0; i < sortedArray.length; i++) {
      var key = sortedArray[i][0];
      var value = sortedArray[i][1];
      newObject[key] = value;
    }
    return newObject;
  }

  function sortWorkersByHashrate(a, b) {
    if (a.hashrate === b.hashrate) {
      return 0;
    } else {
      return a.hashrate < b.hashrate ? -1 : 1;
    }
  }

  this.getReadableHashRateString = function (hashrate) {
    hashrate = hashrate * 1000000;
    if (hashrate < 1000000) {
      return "0 H/s";
    }
    var byteUnits = [
      " H/s",
      " KH/s",
      " MH/s",
      " GH/s",
      " TH/s",
      " PH/s",
      " EH/s",
      " ZH/s",
      " YH/s",
    ];
    var i = Math.floor(Math.log(hashrate / 1000) / Math.log(1000) - 1);
    hashrate = hashrate / 1000 / Math.pow(1000, i + 1);
    return hashrate.toFixed(2) + byteUnits[i];
  };

  function getReadableNetworkHashRateString(hashrate) {
    hashrate = hashrate * 1000000;
    if (hashrate < 1000000) return "0 H/s";
    var byteUnits = [
      " H/s",
      " KH/s",
      " MH/s",
      " GH/s",
      " TH/s",
      " PH/s",
      " EH/s",
      " ZH/s",
      " YH/s",
    ];
    var i = Math.floor(Math.log(hashrate / 1000) / Math.log(1000) - 1);
    hashrate = hashrate / 1000 / Math.pow(1000, i + 1);
    return hashrate.toFixed(2) + byteUnits[i];
  }
};
