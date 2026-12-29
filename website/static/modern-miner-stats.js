// Modern Miner Stats JS using Chart.js
// Global variables
var workerHashrateChart;
// Chart history window: 4 hours of data points
// This will be dynamically calculated based on actual update interval
// Default: 4 hours / 90 seconds = 160 data points
var workerHistoryMax = 160;
var statData;
var totalHash;
var totalImmature;
var totalBal;
var totalPaid;
var totalShares;
var _workerCount = 0;
var _miner = window.location.pathname.split("/").pop() || "";

// Chart.js styling comes from the site theme (static/theme.js)
if (typeof window.applyChartTheme === "function") window.applyChartTheme();

// =====================
// Helper Functions
// =====================

function getReadableHashRateString(hashrate) {
  hashrate = parseFloat(hashrate) * 1000000;
  if (isNaN(hashrate) || hashrate < 1000000) {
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
}

function getReadableLuckTime(lucktime) {
  var luck = parseFloat(lucktime);
  if (isNaN(luck) || !isFinite(luck)) {
    return "N/A";
  }
  var timeUnits = [" Days", " Hours", " Minutes"];
  if (luck < 1) {
    luck = luck * 24;
    if (luck < 1) {
      luck = luck * 60;
      return luck.toFixed(2) + timeUnits[2];
    } else {
      return luck.toFixed(2) + timeUnits[1];
    }
  }
  return luck.toFixed(3) + timeUnits[0];
}

function getWorkerNameFromAddress(w) {
  // worker_stats keys the solo side of a name also used in pool mode "<name>|solo"
  w = String(w).replace(/\|solo$/, "");
  var worker = w;
  // Check if there's a dot in the address (indicating a worker name)
  if (w.indexOf(".") > -1) {
    var parts = w.split(".");
    // Get everything after the first dot as the worker name
    worker = parts.slice(1).join(".");
    // If worker name is empty or just whitespace, use "noname"
    if (!worker || worker.trim().length === 0) {
      worker = "no-name";
    }
  } else {
    // No dot found, so no worker name provided
    worker = "no-name";
  }
  return worker;
}

function getTimeAgoString(unixSeconds) {
  var t = parseFloat(unixSeconds);
  if (!t || isNaN(t) || t <= 0) {
    return "No shares yet";
  }
  var seconds = Math.floor(Date.now() / 1000 - t);
  if (seconds < 0) seconds = 0;
  if (seconds < 60) return seconds + "s ago";
  if (seconds < 3600) return Math.floor(seconds / 60) + "m ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + "h ago";
  return Math.floor(seconds / 86400) + "d ago";
}

// =====================
// Chart Functions
// =====================

function destroyExistingChart() {
  if (workerHashrateChart) {
    workerHashrateChart.destroy();
    workerHashrateChart = null;
  }
}

function initChart() {
  var ctx = document.getElementById("workerHashrateChart");
  if (!ctx) return;

  // Destroy existing chart if it exists
  destroyExistingChart();

  workerHashrateChart = new Chart(ctx, {
    type: "line",
    data: {
      datasets: [],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: "index",
        intersect: false,
      },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            padding: 15,
            usePointStyle: true,
            font: {
              size: 11,
            },
          },
        },
        tooltip: {
          callbacks: {
            label: function (context) {
              return (
                context.dataset.label +
                ": " +
                getReadableHashRateString(context.parsed.y)
              );
            },
          },
        },
      },
      scales: {
        x: {
          type: "time",
          time: {
            displayFormats: {
              hour: "HH:mm",
              minute: "HH:mm",
            },
          },
          grid: {
            display: false,
          },
          ticks: {
            maxTicksLimit: 8,
          },
        },
        y: {
          beginAtZero: true,
          grid: {},
          ticks: {
            callback: function (value) {
              return getReadableHashRateString(value);
            },
          },
        },
      },
    },
  });
}

// Chart points for one worker from the worker_stats history, newest
// workerHistoryMax only
function historyPoints(w) {
  var data = [];
  for (var wh in statData.history[w]) {
    data.push({
      x: statData.history[w][wh].time * 1000,
      y: statData.history[w][wh].hashrate,
    });
  }
  data.sort(function (a, b) { return a.x - b.x; });
  return data.length > workerHistoryMax ? data.slice(-workerHistoryMax) : data;
}

function buildChartData() {
  if (!statData || !statData.history) return;

  var datasets = [];
  var colors =
    typeof window.themeChartColors === "function"
      ? window.themeChartColors()
      : ["#f2b33d", "#3fd3ff", "#36d399", "#a78bfa", "#ff9f43", "#f472b6", "#60a5fa", "#ff5c7a"];

  var colorIndex = 0;

  // Process all workers from history
  for (var w in statData.history) {
    var worker = getWorkerNameFromAddress(w);
    var isSolo =
      /\|solo$/.test(w) ||
      (statData.workers && statData.workers[w] && statData.workers[w].isSolo);

    if (isSolo) {
      worker = worker + " (SOLO)";
    }

    var data = historyPoints(w);

    var color = colors[colorIndex % colors.length];
    datasets.push({
      label: worker,
      data: data,
      borderColor: color,
      backgroundColor: color + "20",
      borderWidth: 1.5,
      fill: false,
      tension: 0.15,
      pointRadius: 0,
      pointHoverRadius: 5,
      hidden: colorIndex > Math.min(_workerCount - 1, 3),
    });

    colorIndex++;
  }

  if (workerHashrateChart) {
    workerHashrateChart.data.datasets = datasets;
    workerHashrateChart.update("none");
  }
}

function updateChartData() {
  if (!statData || !statData.history || !workerHashrateChart) return false;

  var needsRebuild = false;
  var current = [];

  for (var w in statData.history) {
    var worker = getWorkerNameFromAddress(w);
    var isSolo =
      /\|solo$/.test(w) ||
      (statData.workers && statData.workers[w] && statData.workers[w].isSolo);

    if (isSolo) {
      worker = worker + " (SOLO)";
    }

    // Find dataset for this worker
    var dataset = null;
    for (var i = 0; i < workerHashrateChart.data.datasets.length; i++) {
      if (workerHashrateChart.data.datasets[i].label === worker) {
        dataset = workerHashrateChart.data.datasets[i];
        break;
      }
    }

    if (!dataset) {
      needsRebuild = true;
      break;
    }

    // Take the whole history from the response, not just its newest point:
    // after a gap (sleeping tab, dropped live stream) the missed points would
    // otherwise be bridged by a straight line until a page refresh. The
    // dataset object is kept, so lines hidden via the legend stay hidden.
    dataset.data = historyPoints(w);
    current.push(dataset);
  }

  if (needsRebuild) {
    buildChartData();
    if (typeof rebuildWorkerDisplay === "function") {
      rebuildWorkerDisplay();
    }
    return true;
  }
  // drops the lines of workers that left
  workerHashrateChart.data.datasets = current;
  workerHashrateChart.update("none");
  return false;
}

// =====================
// Statistics Functions
// =====================

function calculateAverageHashrate(worker) {
  var totalSum = 0;
  var totalCount = 0;

  if (workerHashrateChart && workerHashrateChart.data.datasets) {
    for (var i = 0; i < workerHashrateChart.data.datasets.length; i++) {
      var dataset = workerHashrateChart.data.datasets[i];

      // worker is a chart label ("rig1" or "rig1 (SOLO)"); null = all workers
      if (worker == null || dataset.label === worker) {
        // Add all data points from this dataset
        for (var j = 0; j < dataset.data.length; j++) {
          totalSum += parseFloat(dataset.data[j].y);
          totalCount++;
        }
      }
    }
  }

  // Return the average (avoid division by zero)
  if (totalCount > 0) {
    return totalSum / totalCount;
  }
  return 0;
}

function updateStats() {
  if (!statData) return;

  // Calculate totalHash from all workers
  totalHash = 0;
  for (var w in statData.workers) {
    totalHash += parseFloat(statData.workers[w].hashrate) || 0;
  }
  totalPaid = parseFloat(statData.paid) || 0;
  totalBal = parseFloat(statData.balance) || 0;
  totalImmature = parseFloat(statData.immature) || 0;
  totalShares = parseFloat(statData.totalShares) || 0;

  // Calculate luck days for all workers
  var luckDays = 0;
  var validWorkers = 0;

  for (var w in statData.workers) {
    var workerLuck = parseFloat(statData.workers[w].luckDays);
    if (!isNaN(workerLuck) && isFinite(workerLuck) && workerLuck > 0) {
      luckDays = luckDays + 1 / workerLuck;
      validWorkers++;
    }
  }

  if (validWorkers > 0) {
    luckDays = 1 / luckDays;
  } else {
    luckDays = 0;
  }

  // Update display elements
  $("#statsHashrate").text(getReadableHashRateString(totalHash));
  $("#statsHashrateAvg").text(
    getReadableHashRateString(calculateAverageHashrate(null)),
  );
  $("#statsLuckDays").text(getReadableLuckTime(luckDays));
  $("#statsTotalImmature").text(totalImmature.toFixed(8));
  $("#statsTotalBal").text(totalBal.toFixed(8));
  $("#statsTotalPaid").text(totalPaid.toFixed(8));
  $("#statsTotalShares").text(getReadableSharesString(totalShares));
}

function updateWorkerStats() {
  if (!statData || !statData.workers) return;

  for (var w in statData.workers) {
    var worker = statData.workers[w];
    var isSolo = worker.isSolo === true;
    var htmlSafeWorkerName =
      (isSolo ? "solo_" : "") +
      w
        .split(".")
        .join("_")
        .replace(/[^\w\s\-]/gi, "");
    var saneWorkerName = getWorkerNameFromAddress(w);

    $("#statsHashrate" + htmlSafeWorkerName).text(
      getReadableHashRateString(worker.hashrate),
    );
    $("#statsHashrateAvg" + htmlSafeWorkerName).text(
      getReadableHashRateString(
        calculateAverageHashrate(isSolo ? saneWorkerName + " (SOLO)" : saneWorkerName),
      ),
    );
    $("#statsLuckDays" + htmlSafeWorkerName).text(
      getReadableLuckTime(worker.luckDays),
    );
    $("#statsPaid" + htmlSafeWorkerName).text(
      parseFloat(worker.paid || 0).toFixed(8),
    );
    $("#statsBalance" + htmlSafeWorkerName).text(
      parseFloat(worker.balance || 0).toFixed(8),
    );
    $("#statsImmature" + htmlSafeWorkerName).text(
      parseFloat(worker.immature || 0).toFixed(8),
    );
    $("#statsShares" + htmlSafeWorkerName).text(
      getReadableSharesString(worker.currRoundShares || 0),
    );
    $("#statsDiff" + htmlSafeWorkerName).html(workerDiffHtml(worker));
    // round shares against the network difficulty (1 = 100%)
    $("#statsEffort" + htmlSafeWorkerName).html(
      window.effortHtml ? window.effortHtml(worker.effort) : "—",
    );
    // Pool workers stay listed while they have shares in the open round, even
    // long after they stopped: say so instead of showing a bare 0 H/s
    $("#statsIdle" + htmlSafeWorkerName).toggle(
      !isSolo &&
        !(worker.hashrate > 0) &&
        worker.currRoundShares > 0 &&
        Date.now() / 1000 - (worker.currRoundTime || 0) > 3600,
    );
    var timeAgoText = getTimeAgoString(worker.currRoundTime);
    // If it contains 'm', 'h', or 'd', it's been over a minute (stale)
    var isStale =
      timeAgoText.includes("m") ||
      timeAgoText.includes("h") ||
      timeAgoText.includes("d");

    $("#statsLastShare" + htmlSafeWorkerName).html(
      ' <span class="last-share-time' +
        (isStale ? " stale" : "") +
        '">' +
        timeAgoText +
        "</span>" +
        (worker.lastShareDiff
          ? ' <span class="last-share-diff">' +
            getReadableDifficultyString(worker.lastShareDiff) +
            "</span>"
          : "—"),
    );
    $("#statsBestShare" + htmlSafeWorkerName).text(
      worker.bestShareDiff
        ? getReadableDifficultyString(worker.bestShareDiff)
        : "—",
    );
    var conn = worker.conn;
    $("#statsConnShares" + htmlSafeWorkerName)
      .html(conn ? connSharesHtml(conn) : "—")
      .attr("title", conn ? connSharesTitle(conn) : null);
    $("#statsPing" + htmlSafeWorkerName).text(
      conn && typeof conn.rtt === "number"
        ? (conn.rtt < 10 ? conn.rtt.toFixed(1) : Math.round(conn.rtt)) + " ms"
        : "—",
    );
  }
}

// Several machines under one worker name each have their own difficulty: show
// the average and the number of connections, not whichever sent the last share
function workerDiffHtml(worker) {
  var conn = worker.conn;
  if (conn && conn.connections > 1 && conn.avgDiff > 0) {
    return (
      '<span class="diff-multi" title="Each connection has its own difficulty">avg ' +
      getReadableDifficultyString(conn.avgDiff) +
      "<br>" +
      Number(conn.connections) +
      " connections</span>"
    );
  }
  return getReadableDifficultyString(worker.diff) || "N/A";
}

// Shares since the worker connected (worker_stats conn): accepted / stale / rejected
function connSharesHtml(conn) {
  var n = function (v) {
    return Number(v || 0).toLocaleString("en-US");
  };
  return (
    n(conn.accepted) +
    " / " +
    '<span class="' + (conn.stale ? "conn-stale" : "") + '">' + n(conn.stale) + "</span>" +
    " / " +
    '<span class="' + (conn.rejected ? "conn-rejected" : "") + '">' + n(conn.rejected) + "</span>"
  );
}

function connSharesTitle(conn) {
  var total = (conn.accepted || 0) + (conn.stale || 0) + (conn.rejected || 0);
  var pct = function (v) {
    return total ? ((100 * (v || 0)) / total).toFixed(2) + "%" : "0%";
  };
  var mins = Math.max(0, Math.floor((Date.now() - conn.since) / 60000));
  var age = mins < 60 ? mins + "m" : Math.floor(mins / 60) + "h " + (mins % 60) + "m";
  return (
    "Connected " + age + " ago" +
    (conn.connections > 1 ? " (" + conn.connections + " connections)" : "") +
    ": accepted " + pct(conn.accepted) +
    ", stale " + pct(conn.stale) +
    ", rejected " + pct(conn.rejected)
  );
}

// =====================
// Long idle pool workers
// =====================

// Pool workers with shares in the open round but none sent for this long are
// left out of the table, chart and count until they mine again. Display only:
// their shares stay in the round and are paid when it ends.
var IDLE_HIDE_SECONDS = 30 * 24 * 3600;
var showIdleWorkers = false;

function hideIdleWorkers(data) {
  var hidden = 0;
  for (var w in data.workers || {}) {
    var worker = data.workers[w];
    if (
      worker.isSolo === true ||
      worker.hashrate > 0 ||
      !(worker.currRoundTime > 0) ||
      Date.now() / 1000 - worker.currRoundTime <= IDLE_HIDE_SECONDS
    )
      continue;
    hidden++;
    if (showIdleWorkers) continue;
    delete data.workers[w];
  }
  // The history covers hours, so it still has workers that left (and the ones
  // hidden above): chart only the workers in the table. A worker that comes
  // back gets its whole line again.
  for (var h in data.history || {}) {
    if (!data.workers || !data.workers[h]) delete data.history[h];
  }
  $("#idleWorkersNote").toggle(hidden > 0);
  $("#idleWorkersText").text(
    hidden +
      (hidden === 1 ? " pool worker" : " pool workers") +
      " idle for over 30 days, shares still pending",
  );
  $("#idleWorkersToggle").text(showIdleWorkers ? "Hide" : "Show");
  return data;
}

function toggleIdleWorkers() {
  showIdleWorkers = !showIdleWorkers;
  loadWorkerStats();
}

// =====================
// Initialization
// =====================

function loadWorkerStats() {
  var url = "/api/worker_stats?addr=" + window._miner;
  console.log("Loading worker stats from:", url);

  $.getJSON(url, function (data) {
    console.log("Received worker data:", data);
    window.statData = hideIdleWorkers(data); // Make it global
    _workerCount = 0;

    for (var w in window.statData.workers) {
      _workerCount++;
    }

    // Calculate optimal history max based on update interval
    // Try to get from global stats config, or use default
    calculateWorkerHistoryMax();

    buildChartData();
    if (typeof rebuildWorkerDisplay === "function") {
      rebuildWorkerDisplay();
    }
    updateStats();
    updateWorkerStats();
  }).fail(function (jqXHR, textStatus, errorThrown) {
    console.error("Failed to load worker stats:", errorThrown);
    console.error("Response:", jqXHR.responseText);
  });
}

function calculateWorkerHistoryMax() {
  // Target: Show 8 hours of history
  var targetHistorySeconds = 28800; // 8 hours

  // Try to get update interval from global stats
  var updateInterval = 60; // Default

  if (
    window.statsData &&
    window.statsData.config &&
    window.statsData.config.website &&
    window.statsData.config.website.stats &&
    window.statsData.config.website.stats.updateInterval
  ) {
    updateInterval = window.statsData.config.website.stats.updateInterval;
  }

  // Calculate how many data points we need for 8 hours
  var calculatedMax = Math.ceil(targetHistorySeconds / updateInterval);

  // Limit between 20 and 500 points to avoid extremes
  calculatedMax = Math.max(20, Math.min(500, calculatedMax));

  workerHistoryMax = calculatedMax;
  console.log(
    "Worker history max set to:",
    workerHistoryMax,
    "points (",
    ((workerHistoryMax * updateInterval) / 60).toFixed(1),
    "minutes)",
  );
}

$(document).ready(function () {
  // Only initialize if we're on a worker stats page
  if (document.getElementById("workerHashrateChart")) {
    // Initialize chart
    initChart();

    // the site's CSP blocks inline onclick; namespaced as this script is
    // loaded again on every visit to a miner page
    $(document)
      .off("click.idleWorkers")
      .on("click.idleWorkers", "#idleWorkersToggle", toggleIdleWorkers);

    // Load initial data
    loadWorkerStats();

    // Listen to the global statsUpdate event instead of creating another EventSource.
    // Hot-swap loads this script again on every visit to a miner page, so the
    // handler is namespaced (replaced, not stacked) and unbinds itself once the
    // miner page is gone; stacked handlers each polled worker_stats and hit
    // the API rate limit.
    $(document).off("statsUpdate.minerStats").on("statsUpdate.minerStats", function (event, globalStats) {
      if (!document.getElementById("workerHashrateChart")) {
        $(document).off("statsUpdate.minerStats");
        return;
      }
      if (document.hidden) return;

      // Only reload worker stats data when global stats update
      // This avoids duplicate API calls
      $.getJSON("/api/worker_stats?addr=" + _miner, function (data) {
        statData = hideIdleWorkers(data);

        // Check for worker count changes
        var wc = 0;

        for (var w in statData.workers) {
          wc++;
        }

        // a worker joined or left: rebuild the table (a new worker used to
        // wait until its first history point reached the chart)
        if (_workerCount != wc) {
          if (typeof rebuildWorkerDisplay === "function") {
            rebuildWorkerDisplay();
          }
          _workerCount = wc;
        }

        updateChartData();
        updateStats();
        // always, also after a rebuild: new table rows only hold "…"
        updateWorkerStats();
      });
    });
  }
});

// Handle window resize
window.addEventListener("resize", function () {
  if (workerHashrateChart) {
    workerHashrateChart.resize();
  }
});

// Clean up on page unload
window.addEventListener("beforeunload", function () {
  destroyExistingChart();
});
